import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../db';
import { authenticateToken } from '../authMiddleware';
import { MercadoPagoConfig, Preference } from 'mercadopago';

const router = express.Router();

const MP_ACCESS_TOKEN = process.env.MERCADO_PAGO_ACCESS_TOKEN || "";
const BASE_URL = process.env.EXPO_PUBLIC_BACKEND_URL || "https://astrobar-app-production-4821.up.railway.app";

const handleCreateOrder = async (req: express.Request, res: express.Response) => {
  try {
    const userId = req.user!.id || req.user!.userId;
    const { items, businessId: bodyBusinessId, deliveryAddress } = req.body;

    if (!items || items.length === 0) {
      return res.status(400).json({ success: false, error: 'No hay items en el pedido' });
    }

    const businessId = bodyBusinessId || items[0]?.businessId || items[0]?.business_id;

    if (!businessId) {
      return res.status(400).json({ success: false, error: 'No se ha especificado el bar para este pedido.' });
    }

    const { sql } = await import("drizzle-orm");

    // 1. Obtener datos del bar desde la tabla businesses
    const businessResult: any = await db.execute(sql`
      SELECT name, image, address FROM businesses WHERE id = ${businessId} LIMIT 1
    `);
    const businessRows = Array.isArray(businessResult[0]) ? businessResult[0] : businessResult;
    const businessName = businessRows[0]?.name || "Bar Registrado";
    const businessImage = businessRows[0]?.image || "";
    const businessAddress = businessRows[0]?.address || "Consumo en Local";

    // 2. Obtener la cuenta de Mercado Pago vinculada al Bar
    const mpResult: any = await db.execute(sql`
      SELECT mp_user_id, access_token 
      FROM mercadopago_accounts 
      WHERE business_id = ${businessId} 
      LIMIT 1
    `);

    const mpRows = Array.isArray(mpResult[0]) ? mpResult[0] : mpResult;
    const mpAccount = mpRows[0];

    if (!mpAccount || !mpAccount.mp_user_id || !mpAccount.access_token) {
      return res.status(400).json({
        success: false,
        error: 'El bar seleccionado aún no vinculó correctamente su cuenta de Mercado Pago para recibir ventas.',
      });
    }

    // 3. Obtener comisión configurada para el bar
    const commissionResult: any = await db.execute(sql`
      SELECT platform_commission 
      FROM business_commissions 
      WHERE business_id = ${businessId} 
      LIMIT 1
    `);

    const commRows = Array.isArray(commissionResult[0]) ? commissionResult[0] : commissionResult;
    const commissionRate = commRows[0]?.platform_commission 
      ? parseFloat(commRows[0].platform_commission) / 100 
      : 0.15;

    // 4. Procesar Ítems y Calcular Totales usando el precio real en pesos de la base de datos
    let calculatedSubtotal = 0;
    const orderItems = [];

    for (const item of items) {
      const rawProductId = item.id || item.productId;
      let itemPriceInPesos = Number(item.price || item.productPrice || 0);
      let resolvedName = item.name || item.productName || 'Producto de Menú';

      if (rawProductId) {
        const prodResult: any = await db.execute(sql`
          SELECT name, price FROM products WHERE id = ${String(rawProductId)} LIMIT 1
        `);
        const prodRows = Array.isArray(prodResult[0]) ? prodResult[0] : prodResult;
        if (prodRows[0]) {
          itemPriceInPesos = Number(prodRows[0].price);
          resolvedName = prodRows[0].name || resolvedName;
        }
      }

      const qty = Number(item.quantity || 1);
      const subtotalItem = itemPriceInPesos * qty;
      calculatedSubtotal += subtotalItem;

      orderItems.push({
        id: uuidv4(),
        productId: String(rawProductId || uuidv4()),
        productName: resolvedName,
        productPrice: itemPriceInPesos,
        quantity: qty,
        subtotal: subtotalItem,
        notes: item.notes || null,
      });
    }

    const finalTotal = calculatedSubtotal;
    const platformFee = Math.round(finalTotal * commissionRate);
    const orderId = uuidv4();
    const itemsJson = JSON.stringify(orderItems);
    const finalAddress = deliveryAddress || businessAddress;

    // 5. Registrar Pedido en la tabla 'orders'
    await db.execute(sql`
      INSERT INTO orders (
        id, user_id, business_id, business_name, business_image, items, status, payment_method, delivery_address, subtotal, productos_base, astrobar_commission, delivery_fee, total
      ) VALUES (
        ${orderId}, ${userId}, ${businessId}, ${businessName}, ${businessImage}, ${itemsJson}, 'pending', 'mercadopago', ${finalAddress}, ${Math.round(calculatedSubtotal)}, ${Math.round(calculatedSubtotal)}, ${platformFee}, 0, ${Math.round(finalTotal)}
      )
    `);

    // 6. Generar Preferencia de Mercado Pago usando el access_token del DUEÑO DEL BAR
    const sellerMpUserId = Number(mpAccount.mp_user_id);

    let platformUserId: number | null = null;
    try {
      const tokenParts = MP_ACCESS_TOKEN.split('-');
      if (tokenParts.length > 1 && !isNaN(Number(tokenParts[1]))) {
        platformUserId = Number(tokenParts[1]);
      }
    } catch (e) {
      console.warn("Could not parse platform user ID from token");
    }

    const isSameAccountAsPlatform = Boolean(platformUserId && platformUserId === sellerMpUserId);

    const preferenceBody: any = {
      items: orderItems.map((item) => ({
        id: item.productId,
        title: item.productName,
        quantity: item.quantity,
        unit_price: item.productPrice,
        currency_id: 'ARS',
      })),
      external_reference: orderId,
      notification_url: `${BASE_URL}/api/mp/webhook`,
      back_urls: {
        success: 'astrobar://payment-success',
        failure: 'astrobar://payment-failure',
        pending: 'astrobar://payment-pending',
      },
      auto_return: 'approved',
    };

    if (!isSameAccountAsPlatform && platformFee > 0) {
      preferenceBody.marketplace_fee = platformFee;
    }

    const sellerClient = new MercadoPagoConfig({ accessToken: mpAccount.access_token });
    const mpPreference = new Preference(sellerClient);
    const preferenceResult = await mpPreference.create({ body: preferenceBody });

    res.json({
      success: true,
      transactionId: orderId,
      initPoint: preferenceResult.init_point,
    });
  } catch (error: any) {
    console.error('Error creating order with MP:', error);
    res.status(500).json({ success: false, error: error.message || 'Error al procesar el pago' });
  }
};

router.post('/', authenticateToken, handleCreateOrder);
router.post('/create', authenticateToken, handleCreateOrder);

router.get('/my', authenticateToken, async (req, res) => {
  try {
    const userId = req.user!.id || req.user!.userId;
    const { sql } = await import("drizzle-orm");

    const result: any = await db.execute(sql`
      SELECT o.*, b.name as business_name, b.address as business_address
      FROM orders o
      JOIN businesses b ON o.business_id = b.id
      WHERE o.user_id = ${userId}
      ORDER BY o.created_at DESC
    `);

    const orders = Array.isArray(result[0]) ? result[0] : result;

    for (const order of orders) {
      if (typeof order.items === 'string') {
        try {
          order.items = JSON.parse(order.items);
        } catch (e) {
          order.items = [];
        }
      }
    }

    res.json({ success: true, orders });
  } catch (error: any) {
    console.error('Error fetching orders:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:id/cancel', authenticateToken, async (req, res) => {
  try {
    const userId = req.user!.id || req.user!.userId;
    const { id } = req.params;
    const { sql } = await import("drizzle-orm");

    const result: any = await db.execute(sql`
      SELECT * FROM orders WHERE id = ${id} AND user_id = ${userId}
    `);

    const orders = Array.isArray(result[0]) ? result[0] : result;

    if (!orders || orders.length === 0) {
      return res.status(404).json({ success: false, error: 'Pedido no encontrado' });
    }

    await db.execute(sql`
      UPDATE orders SET status = 'cancelled' WHERE id = ${id}
    `);

    res.json({ success: true, message: 'Pedido cancelado' });
  } catch (error: any) {
    console.error('Error cancelling order:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;