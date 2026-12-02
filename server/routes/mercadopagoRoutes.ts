import express from "express";
import { authenticateToken, requireRole } from "../authMiddleware";
import { mercadopagoAccounts, promotionTransactions, businesses } from "@shared/schema-mysql";
import { db } from "../db";
import { eq, sql } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { MercadoPagoConfig, Preference } from "mercadopago";

const router = express.Router();

const MP_CLIENT_ID = process.env.MERCADO_PAGO_CLIENT_ID || "";
const MP_CLIENT_SECRET = process.env.MERCADO_PAGO_CLIENT_SECRET || "";
const BASE_URL =
  process.env.EXPO_PUBLIC_BACKEND_URL ||
  process.env.BACKEND_URL ||
  "https://astrobar-app-production-4821.up.railway.app";
const MP_REDIRECT_URI = `${BASE_URL}/api/mp/callback`;
const MP_ACCESS_TOKEN_ENV = process.env.MERCADO_PAGO_ACCESS_TOKEN || "";

function normalizeCommissionRate(rawValue: unknown): number {
  const num = Number(rawValue);
  if (!Number.isFinite(num) || num <= 0) return 0.3;
  return num > 1 ? num / 100 : num;
}

function normalizeRows(rawResult: any): any[] {
  if (!rawResult) return [];
  if (Array.isArray(rawResult)) {
    return Array.isArray(rawResult[0]) ? rawResult[0] : rawResult;
  }
  if (Array.isArray(rawResult.rows)) {
    return rawResult.rows;
  }
  return [];
}

async function fetchPaymentFromMercadoPago(
  paymentId: string | number,
  tokens: string[]
): Promise<{ payment: any | null; usedToken?: string }> {
  const uniqueTokens = Array.from(
    new Set(tokens.filter((t) => typeof t === "string" && t.trim().length > 0))
  );

  for (const token of uniqueTokens) {
    try {
      const response = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (response.ok) {
        const data = await response.json();
        return { payment: data, usedToken: token };
      }
    } catch (err) {
      console.warn(`⚠️ Error consultando pago ${paymentId} en MP con token parcial:`, err);
    }
  }

  return { payment: null };
}

// ==========================================
// 1. OAUTH - Iniciar vinculación de cuenta MP (Bares o Admin)
// ==========================================
router.get("/connect", authenticateToken, async (req, res) => {
  try {
    let stateParam = "PLATFORM";

    if (req.user!.role === "business_owner") {
      const requestedBusinessId =
        typeof req.query.businessId === "string" ? req.query.businessId.trim() : "";
      const ownerBusinesses = await db
        .select()
        .from(businesses)
        .where(eq(businesses.ownerId, req.user!.id));

      const business =
        (requestedBusinessId && ownerBusinesses.find((b) => b.id === requestedBusinessId)) ||
        ownerBusinesses[0];

      if (!business) {
        return res.status(404).json({ error: "Negocio no encontrado" });
      }
      stateParam = business.id;
    } else if (req.user!.role !== "admin" && req.user!.role !== "super_admin") {
      return res.status(403).json({ error: "No tienes permisos para esta acción" });
    }

    const authUrl = `https://auth.mercadopago.com.ar/authorization?client_id=${MP_CLIENT_ID}&response_type=code&platform_id=mp&state=${stateParam}&redirect_uri=${encodeURIComponent(MP_REDIRECT_URI)}`;

    if (req.headers.accept && req.headers.accept.includes("text/html")) {
      return res.redirect(authUrl);
    }

    res.json({ success: true, authUrl });
  } catch (error: any) {
    console.error("Error generating MP auth URL:", error);
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 2. CALLBACK - Recibir el código de autorización tras login en MP
// ==========================================
router.get("/callback", async (req, res) => {
  try {
    const { code, state } = req.query;

    if (!code || !state) {
      return res.status(400).send("Código de autorización o estado faltante.");
    }

    let targetId: string | null = null;
    try {
      const parsedState = JSON.parse(decodeURIComponent(state as string));
      targetId = parsedState.businessId || state;
    } catch {
      targetId = state as string;
    }

    if (!targetId) {
      return res.status(400).send("Sesión de autorización inválida o expirada.");
    }

    const tokenResponse = await fetch("https://api.mercadopago.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: MP_CLIENT_ID,
        client_secret: MP_CLIENT_SECRET,
        code,
        grant_type: "authorization_code",
        redirect_uri: MP_REDIRECT_URI,
      }),
    });

    const tokenData: any = await tokenResponse.json();

    if (!tokenData.access_token) {
      console.error("Respuesta fallida de MP Token:", tokenData);
      throw new Error(
        tokenData.message || "No se pudo obtener el token de acceso de Mercado Pago."
      );
    }

    const existingAccounts = await db
      .select()
      .from(mercadopagoAccounts)
      .where(eq(mercadopagoAccounts.mpUserId, String(tokenData.user_id)))
      .limit(1);

    if (
      existingAccounts.length > 0 &&
      existingAccounts[0].businessId !== targetId &&
      targetId !== "PLATFORM"
    ) {
      return res.status(400).send(`
        <!DOCTYPE html>
        <html lang="es">
        <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Cuenta Ya Vinculada - AstroBar</title>
          <style>
            body { background-color: #11011E; color: #FFFFFF; font-family: system-ui, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; text-align: center; }
            .card { background: #1A042B; border: 2px solid #ef4444; border-radius: 20px; padding: 30px; max-width: 360px; }
            h1 { color: #ef4444; font-size: 22px; margin-bottom: 10px; }
            p { color: #cbd5e1; font-size: 14px; line-height: 1.5; }
            .btn { display: inline-block; margin-top: 20px; background: #F16A30; color: #fff; padding: 12px 24px; text-decoration: none; border-radius: 50px; font-weight: bold; }
          </style>
        </head>
        <body>
          <div class="card">
            <h1>Cuenta Ya Vinculada ⚠️</h1>
            <p>Esta cuenta de Mercado Pago ya se encuentra asociada a otro comercio en AstroBar.</p>
            <a href="astrobar://mp-connected?success=false" class="btn">Volver a AstroBar App</a>
          </div>
        </body>
        </html>
      `);
    }

    await db.delete(mercadopagoAccounts).where(eq(mercadopagoAccounts.businessId, targetId));

    const accountId = uuidv4();
    await db.insert(mercadopagoAccounts).values({
      id: accountId,
      businessId: targetId,
      mpUserId: String(tokenData.user_id),
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      publicKey: tokenData.public_key,
      expiresAt: new Date(Date.now() + (tokenData.expires_in || 15552000) * 1000),
      isActive: true,
    });

    console.log(`✅ Cuenta de Mercado Pago conectada con éxito para: ${targetId}`);

    res.send(`
      <!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Conexión Exitosa - AstroBar</title>
        <style>
          body { background-color: #11011E; color: #FFFFFF; font-family: system-ui, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; text-align: center; }
          .card { background: #1A042B; border: 2px solid #F16A30; border-radius: 20px; padding: 30px; max-width: 360px; box-shadow: 0 0 30px rgba(241, 106, 48, 0.3); }
          h1 { color: #22c55e; font-size: 24px; margin-bottom: 10px; }
          p { color: #cbd5e1; font-size: 14px; line-height: 1.5; }
          .btn { display: inline-block; margin-top: 20px; background: #F16A30; color: #fff; padding: 12px 24px; text-decoration: none; border-radius: 50px; font-weight: bold; }
        </style>
      </head>
      <body>
        <div class="card">
          <h1>¡Mercado Pago Conectado! 🎉</h1>
          <p>La cuenta ya está lista para recibir pagos e ingresos automáticos.</p>
          <a href="astrobar://mp-connected?success=true" class="btn">Volver a AstroBar App</a>
        </div>
        <script>
          setTimeout(function() { window.location.href = "astrobar://mp-connected?success=true"; }, 1500);
        </script>
      </body>
      </html>
    `);
  } catch (error: any) {
    console.error("Error in MP callback:", error);
    res.status(500).send(`
      <body style="background:#11011E;color:#fff;font-family:sans-serif;text-align:center;padding:50px;">
        <h2 style="color:#ef4444;">Error al conectar Mercado Pago</h2>
        <p>${error.message}</p>
        <a href="astrobar://mp-connected?success=false" style="color:#F16A30;">Volver a la App</a>
      </body>
    `);
  }
});

// ==========================================
// 3. ESTADO DE CONEXIÓN
// ==========================================
router.get("/status", authenticateToken, async (req, res) => {
  try {
    let targetId = "PLATFORM";

    if (req.user!.role === "business_owner") {
      const requestedBusinessId =
        typeof req.query.businessId === "string" ? req.query.businessId.trim() : "";
      const ownerBusinesses = await db
        .select()
        .from(businesses)
        .where(eq(businesses.ownerId, req.user!.id));

      const business =
        (requestedBusinessId && ownerBusinesses.find((b) => b.id === requestedBusinessId)) ||
        ownerBusinesses[0];

      if (!business) return res.status(404).json({ error: "Negocio no encontrado" });
      targetId = business.id;
    } else if (req.user!.role !== "admin" && req.user!.role !== "super_admin") {
      return res.status(403).json({ error: "No tienes permisos" });
    }

    const [mpAccount] = await db
      .select()
      .from(mercadopagoAccounts)
      .where(eq(mercadopagoAccounts.businessId, targetId))
      .limit(1);

    if (!mpAccount) {
      return res.json({ success: true, connected: false });
    }

    res.json({
      success: true,
      connected: true,
      mpUserId: mpAccount.mpUserId,
      isActive: mpAccount.isActive,
      expiresAt: mpAccount.expiresAt,
    });
  } catch (error: any) {
    console.error("Error checking MP status:", error);
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 4. DESCONECTAR CUENTA MP
// ==========================================
router.post("/disconnect", authenticateToken, async (req, res) => {
  try {
    let targetId = "PLATFORM";

    if (req.user!.role === "business_owner") {
      const requestedBusinessId =
        typeof req.body?.businessId === "string" ? req.body.businessId.trim() : "";
      const ownerBusinesses = await db
        .select()
        .from(businesses)
        .where(eq(businesses.ownerId, req.user!.id));

      const business =
        (requestedBusinessId && ownerBusinesses.find((b) => b.id === requestedBusinessId)) ||
        ownerBusinesses[0];

      if (!business) return res.status(404).json({ error: "Negocio no encontrado" });
      targetId = business.id;
    } else if (req.user!.role !== "admin" && req.user!.role !== "super_admin") {
      return res.status(403).json({ error: "No tienes permisos" });
    }

    await db.delete(mercadopagoAccounts).where(eq(mercadopagoAccounts.businessId, targetId));

    res.json({ success: true, message: "Cuenta de Mercado Pago desconectada con éxito" });
  } catch (error: any) {
    console.error("Error disconnecting MP:", error);
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 5. CREAR PAGO CON SPLIT MARKETPLACE
// ==========================================
router.post("/create-payment", authenticateToken, async (req, res) => {
  try {
    const { transactionId } = req.body;

    if (!transactionId) {
      return res.status(400).json({ error: "transactionId requerido" });
    }

    const [transaction] = await db
      .select()
      .from(promotionTransactions)
      .where(eq(promotionTransactions.id, transactionId))
      .limit(1);

    if (!transaction) {
      return res.status(404).json({ error: "Transacción no encontrada" });
    }

    if (String(transaction.userId) !== String(req.user!.id)) {
      return res.status(403).json({ error: "No tenés permiso para pagar esta transacción" });
    }

    if (String(transaction.status || "").toLowerCase() !== "pending") {
      return res.status(400).json({
        error: `La transacción ya está en estado "${transaction.status}"`,
      });
    }

    const [barAccount] = await db
      .select()
      .from(mercadopagoAccounts)
      .where(eq(mercadopagoAccounts.businessId, transaction.businessId))
      .limit(1);

    if (!barAccount || !barAccount.accessToken || !barAccount.isActive) {
      return res.status(400).json({
        error: "El bar aún no vinculó su cuenta de Mercado Pago para recibir ventas.",
      });
    }

    const [platformAccount] = await db
      .select()
      .from(mercadopagoAccounts)
      .where(eq(mercadopagoAccounts.businessId, "PLATFORM"))
      .limit(1);
    const activePlatformToken = platformAccount?.accessToken || MP_ACCESS_TOKEN_ENV;

    if (!activePlatformToken) {
      return res.status(500).json({
        error: "La plataforma AstroBar no tiene una cuenta recaudadora maestra configurada.",
      });
    }

    const commissionResult: any = await db.execute(sql`
      SELECT platform_commission
      FROM business_commissions
      WHERE business_id = ${transaction.businessId}
      LIMIT 1
    `);

    const commissionRows = Array.isArray(commissionResult[0]) ? commissionResult[0] : commissionResult;
    const commissionRate = normalizeCommissionRate(commissionRows?.[0]?.platform_commission);

    const totalAmount = Number(transaction.amountPaid) || 0;
    if (totalAmount <= 0) {
      return res.status(400).json({ error: "Monto de pago inválido" });
    }

    const rawFee =
      Number(transaction.platformCommission) > 0
        ? Number(transaction.platformCommission)
        : Number((totalAmount * commissionRate).toFixed(2));
    const platformFee = rawFee > 0 && rawFee < totalAmount ? Number(rawFee.toFixed(2)) : 0;
    const businessAmount = Number((totalAmount - platformFee).toFixed(2));

    const sellerClient = new MercadoPagoConfig({ accessToken: barAccount.accessToken });

    const preferenceBody: any = {
      items: [
        {
          id: String(transaction.id),
          title: "Promoción AstroBar",
          quantity: 1,
          unit_price: totalAmount,
          currency_id: "ARS",
        },
      ],
      external_reference: String(transaction.id),
      notification_url: `${BASE_URL}/api/mp/webhook`,
      back_urls: {
        success: `astrobar://payment-success?transactionId=${transaction.id}`,
        failure: `astrobar://payment-failure?transactionId=${transaction.id}`,
        pending: `astrobar://payment-pending?transactionId=${transaction.id}`,
      },
      auto_return: "approved",
      metadata: {
        transaction_id: String(transaction.id),
        business_id: String(transaction.businessId),
        seller_mp_user_id: String(barAccount.mpUserId),
        platform_fee: platformFee,
        business_amount: businessAmount,
      },
    };

    if (platformFee > 0 && String(platformAccount?.mpUserId || "") !== String(barAccount.mpUserId)) {
      preferenceBody.marketplace_fee = platformFee;
    }

    const mpPreference = new Preference(sellerClient);
    const result: any = await mpPreference.create({ body: preferenceBody });

    await db
      .update(promotionTransactions)
      .set({
        mpPreferenceId: result.id,
        updatedAt: new Date(),
      } as any)
      .where(eq(promotionTransactions.id, transaction.id));

    res.json({
      success: true,
      preferenceId: result.id,
      initPoint: result.init_point,
      commission: `${(commissionRate * 100).toFixed(0)}%`,
      businessAmount,
      platformFee,
    });
  } catch (error: any) {
    console.error("Error creating MP payment:", error);
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 6. WEBHOOK - Recibir notificaciones de MP
// ==========================================
router.post("/webhook", async (req, res) => {
  try {
    const type = req.body?.type || req.query?.type || req.query?.topic;
    const paymentId = req.body?.data?.id || req.query?.["data.id"] || req.query?.id;

    if (
      (type === "payment" || type === "payment.updated" || type === "payment.created") &&
      paymentId
    ) {
      const [platformAccount] = await db
        .select()
        .from(mercadopagoAccounts)
        .where(eq(mercadopagoAccounts.businessId, "PLATFORM"))
        .limit(1);
      const activePlatformToken = platformAccount?.accessToken || MP_ACCESS_TOKEN_ENV;

      const allMpAccounts = await db.select().from(mercadopagoAccounts);
      const candidateTokens: string[] = [
        activePlatformToken,
        ...(allMpAccounts.map((acc) => acc.accessToken).filter(Boolean) as string[]),
      ];

      const { payment } = await fetchPaymentFromMercadoPago(paymentId, candidateTokens);

      if (!payment) {
        console.warn(
          `⚠️ No se pudo verificar pago ${paymentId} en MP con ningún token disponible`
        );
        return res.status(200).send("OK");
      }

      const referenceId = payment?.external_reference ? String(payment.external_reference) : "";

      if (payment?.status === "approved" && referenceId) {
        // 1. Revisar si es un pedido normal de menú en la tabla 'orders'
        const orderRows = normalizeRows(
          await db.execute(sql`
            SELECT id, business_id, status, total
            FROM orders
            WHERE id = ${referenceId}
            LIMIT 1
          `)
        );

        if (orderRows.length > 0) {
          const order = orderRows[0];
          const [barMp] = await db
            .select()
            .from(mercadopagoAccounts)
            .where(eq(mercadopagoAccounts.businessId, String(order.business_id)))
            .limit(1);

          const verifiedOrderPayment = barMp?.accessToken
            ? (await fetchPaymentFromMercadoPago(paymentId, [barMp.accessToken])).payment || payment
            : payment;

          if (verifiedOrderPayment?.status === "approved") {
            const currentStatus = String(order.status || "").toLowerCase();
            if (currentStatus === "pending") {
              await db.execute(sql`
                UPDATE orders
                SET status = 'confirmed', updated_at = NOW()
                WHERE id = ${referenceId}
              `);
              console.log(`✅ Pedido de menú ${referenceId} confirmado vía pago MP ${paymentId}`);
            }
          }
          return res.status(200).send("OK");
        }

        // 2. Revisar si es una transacción de promoción en 'promotion_transactions'
        const [existingTx] = await db
          .select()
          .from(promotionTransactions)
          .where(eq(promotionTransactions.id, referenceId))
          .limit(1);

        if (existingTx) {
          const paidAmount = Number(payment.transaction_amount || 0);
          const expectedAmount = Number(existingTx.amountPaid || 0);

          if (expectedAmount > 0 && Math.abs(paidAmount - expectedAmount) > 0.05) {
            console.warn(
              `⚠️ Monto discrepante en tx ${referenceId}: MP=${paidAmount}, esperado=${expectedAmount}`
            );
          }

          if (existingTx.status !== "confirmed" && existingTx.status !== "redeemed") {
            await db
              .update(promotionTransactions)
              .set({
                status: "confirmed",
                mpPaymentId: String(paymentId),
                updatedAt: new Date(),
              })
              .where(eq(promotionTransactions.id, referenceId));

            console.log(
              `✅ Pago ${paymentId} aprobado y confirmado para transacción ${referenceId} (fee_details: ${JSON.stringify(
                payment.fee_details || []
              )})`
            );
          }
        }
      }
    }

    res.status(200).send("OK");
  } catch (error: any) {
    console.error("Error processing MP webhook:", error);
    res.status(500).send("Error");
  }
});

// ==========================================
// 7. ADMIN - Ver todas las cuentas MP conectadas
// ==========================================
router.get("/admin/accounts", authenticateToken, requireRole("admin"), async (req, res) => {
  try {
    const result: any = await db.execute(sql`
      SELECT 
        ma.id,
        ma.business_id as businessId,
        COALESCE(b.name, 'Plataforma AstroBar') as businessName,
        ma.mp_user_id as mpUserId,
        ma.is_active as isActive,
        ma.expires_at as expiresAt,
        ma.created_at as createdAt
      FROM mercadopago_accounts ma
      LEFT JOIN businesses b ON ma.business_id = b.id
      ORDER BY ma.created_at DESC
    `);

    const accounts = Array.isArray(result[0]) ? result[0] : result;

    res.json({ success: true, accounts });
  } catch (error: any) {
    console.error("Error fetching MP accounts:", error);
    res.status(500).json({ error: error.message });
  }
});

export default router;