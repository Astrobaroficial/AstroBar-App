import express from "express";
import { authenticateToken, requireRole } from "../authMiddleware";
import { db } from "../db";
import { sql } from "drizzle-orm";

const router = express.Router();

const MP_PLATFORM_ACCESS_TOKEN = process.env.MERCADO_PAGO_ACCESS_TOKEN || "";
const BACKEND_URL = process.env.BACKEND_URL || "https://astrobar-app-production-4821.up.railway.app";

// CREAR PAGO CON CHECKOUT PRO + SPLIT (MARKETPLACE)
router.post("/create-payment", authenticateToken, requireRole("customer"), async (req, res) => {
  try {
    const userId = req.user!.id || req.user!.userId;
    const { transactionId } = req.body;

    if (!transactionId) {
      return res.status(400).json({ success: false, error: "transactionId requerido" });
    }

    if (!MP_PLATFORM_ACCESS_TOKEN) {
      return res.status(500).json({
        success: false,
        error: "Falta configurar MERCADO_PAGO_ACCESS_TOKEN en el servidor",
      });
    }

    // 1. Obtener datos de la transacción con comisión
    const txResult: any = await db.execute(sql`
      SELECT 
        pt.id,
        pt.status,
        pt.amount_paid,
        pt.platform_commission,
        pt.business_revenue,
        pt.business_id,
        pt.promotion_id,
        p.title,
        p.promo_price,
        b.name as business_name
      FROM promotion_transactions pt
      JOIN promotions p ON pt.promotion_id = p.id
      JOIN businesses b ON pt.business_id = b.id
      WHERE pt.id = ${transactionId} AND pt.user_id = ${userId}
      LIMIT 1
    `);

    const txRows = Array.isArray(txResult[0]) ? txResult[0] : txResult;
    if (!txRows || txRows.length === 0) {
      return res.status(404).json({ success: false, error: "Transacción no encontrada" });
    }

    const transaction = txRows[0];

    // 2. Obtener cuenta MP del bar (vendedor)
    const barMPResult: any = await db.execute(sql`
      SELECT mp_user_id, access_token, is_active
      FROM mercadopago_accounts
      WHERE business_id = ${transaction.business_id} AND is_active = true
      LIMIT 1
    `);

    const barMPRows = Array.isArray(barMPResult[0]) ? barMPResult[0] : barMPResult;
    if (!barMPRows || barMPRows.length === 0 || !barMPRows[0].access_token) {
      return res.status(400).json({
        success: false,
        error: "El bar no tiene Mercado Pago configurado",
        hint: "El bar debe conectar su cuenta de Mercado Pago primero",
      });
    }

    const sellerAccount = barMPRows[0];
    const sellerAccessToken: string = String(sellerAccount.access_token).trim();

    const productPrice = Number(transaction.promo_price) || 0;
    const platformFee = Number(transaction.platform_commission) || 0;
    const totalAmount = Number(transaction.amount_paid) || productPrice;

    if (totalAmount <= 0) {
      return res.status(400).json({ success: false, error: "Monto de pago inválido" });
    }

    // Evitar marketplace_fee mayor o igual al total cobrado
    const safeMarketplaceFee =
      platformFee > 0 && platformFee < totalAmount ? Number(platformFee.toFixed(2)) : 0;

    // 3. Crear preference en la cuenta del vendedor usando el token OAuth del bar
    // para que la comisión (marketplace_fee) vaya a la cuenta dueña de la aplicación (AstroBar)
    const preference: Record<string, any> = {
      items: [
        {
          id: String(transaction.promotion_id),
          title: `${transaction.title} - ${transaction.business_name}`,
          description: `Promoción en ${transaction.business_name}`,
          quantity: 1,
          unit_price: Number(totalAmount.toFixed(2)),
          currency_id: "ARS",
        },
      ],
      payer: {
        email: req.user!.email || "cliente@astrobar.app",
        name: req.user!.name || "Cliente",
      },
      back_urls: {
        success: `astrobar://payment-success?transactionId=${transactionId}`,
        failure: `astrobar://payment-failure?transactionId=${transactionId}`,
        pending: `astrobar://payment-pending?transactionId=${transactionId}`,
      },
      auto_return: "approved",
      external_reference: String(transactionId),
      notification_url: `${BACKEND_URL}/api/webhooks/mercadopago`,
      statement_descriptor: "AstroBar",
      binary_mode: false,
      expires: true,
      expiration_date_from: new Date().toISOString(),
      expiration_date_to: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      metadata: {
        transaction_id: String(transactionId),
        business_id: String(transaction.business_id),
        seller_mp_user_id: String(sellerAccount.mp_user_id),
        promotion_id: String(transaction.promotion_id),
        user_id: String(userId),
        platform_fee: safeMarketplaceFee,
        product_price: productPrice,
      },
    };

    if (safeMarketplaceFee > 0) {
      preference.marketplace = "AstroBar";
      preference.marketplace_fee = safeMarketplaceFee;
    }

    const mpResponse = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sellerAccessToken}`,
        "X-Idempotency-Key": String(transactionId),
      },
      body: JSON.stringify(preference),
    });

    const mpData: any = await mpResponse.json();

    if (!mpResponse.ok || !mpData?.id) {
      console.error("❌ Mercado Pago preference error:", mpData);
      throw new Error(mpData?.message || "Error al crear preference en Mercado Pago");
    }

    await db.execute(sql`
      UPDATE promotion_transactions
      SET 
        mp_preference_id = ${mpData.id},
        updated_at = NOW()
      WHERE id = ${transactionId}
    `);

    res.json({
      success: true,
      initPoint: mpData.init_point,
      sandboxInitPoint: mpData.sandbox_init_point,
      preferenceId: mpData.id,
      amount: totalAmount,
      breakdown: {
        productPrice,
        platformFee: safeMarketplaceFee,
        businessRevenue: Number(transaction.business_revenue) || Math.max(0, totalAmount - safeMarketplaceFee),
        total: totalAmount,
      },
    });
  } catch (error: any) {
    console.error("❌ Error creating payment:", error);
    res.status(500).json({
      success: false,
      error: error.message || "Error al crear pago",
    });
  }
});

// VERIFICAR ESTADO DE PAGO (CON CONSULTA OPCIONAL EN TIEMPO REAL A MP)
router.get("/payment-status/:transactionId", authenticateToken, async (req, res) => {
  try {
    const { transactionId } = req.params;
    const userId = req.user!.id || req.user!.userId;

    const result: any = await db.execute(sql`
      SELECT 
        pt.id,
        pt.status,
        pt.mp_payment_id,
        pt.mp_preference_id,
        pt.amount_paid,
        pt.platform_commission,
        pt.business_revenue,
        pt.created_at,
        pt.redeemed_at,
        p.title,
        b.name as business_name
      FROM promotion_transactions pt
      JOIN promotions p ON pt.promotion_id = p.id
      JOIN businesses b ON pt.business_id = b.id
      WHERE pt.id = ${transactionId} AND pt.user_id = ${userId}
      LIMIT 1
    `);

    const rows = Array.isArray(result[0]) ? result[0] : result;
    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, error: "Transacción no encontrada" });
    }

    const transaction = rows[0];
    let mpPaymentStatus: string | null = null;
    let mpFeeDetails: any[] = [];

    // Si ya hay un payment_id numérico real de MP, consultamos directamente a la API de MP para validar
    if (transaction.mp_payment_id && /^\d+$/.test(String(transaction.mp_payment_id)) && MP_PLATFORM_ACCESS_TOKEN) {
      try {
        const mpPayRes = await fetch(
          `https://api.mercadopago.com/v1/payments/${transaction.mp_payment_id}`,
          {
            headers: {
              Authorization: `Bearer ${MP_PLATFORM_ACCESS_TOKEN}`,
            },
          }
        );
        if (mpPayRes.ok) {
          const mpPayData: any = await mpPayRes.json();
          mpPaymentStatus = mpPayData?.status || null;
          mpFeeDetails = Array.isArray(mpPayData?.fee_details) ? mpPayData.fee_details : [];
        }
      } catch (err) {
        console.warn("⚠️ No se pudo consultar pago directo en MP:", err);
      }
    }

    res.json({
      success: true,
      transaction: {
        id: transaction.id,
        status: transaction.status,
        mpPaymentId: transaction.mp_payment_id,
        mpPreferenceId: transaction.mp_preference_id,
        mpPaymentStatus,
        mpVerifiedApproved: mpPaymentStatus === "approved",
        mpFeeDetails,
        amount: Number(transaction.amount_paid) || 0,
        platformFee: Number(transaction.platform_commission) || 0,
        businessRevenue: Number(transaction.business_revenue) || 0,
        title: transaction.title,
        businessName: transaction.business_name,
        createdAt: transaction.created_at,
        redeemedAt: transaction.redeemed_at,
      },
    });
  } catch (error: any) {
    console.error("Error getting payment status:", error);
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;