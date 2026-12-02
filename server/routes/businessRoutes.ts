import express from "express";
import { authenticateToken, requireRole } from "../authMiddleware";
import { businesses, promotionTransactions, products, promotions, reviews, users } from "@shared/schema-mysql";
import { db } from "../db";
import { eq, desc, and, gte, lte, inArray, sql } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";

const router = express.Router();

console.log("🔧 Business routes loaded");

function extractBusinessId(req: express.Request, bodyBusinessId?: unknown): string | undefined {
  const fromQuery = typeof req.query.businessId === "string" ? req.query.businessId.trim() : "";
  if (fromQuery) return fromQuery;

  const fromBody = typeof bodyBusinessId === "string" ? bodyBusinessId.trim() : "";
  if (fromBody) return fromBody;

  const headerVal = req.headers["x-business-id"];
  if (typeof headerVal === "string" && headerVal.trim()) {
    return headerVal.trim();
  }
  if (Array.isArray(headerVal) && headerVal[0]?.trim()) {
    return headerVal[0].trim();
  }

  return undefined;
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

function getOrderAmountPesos(order: any): number {
  const val = Number(order.productos_base ?? order.subtotal ?? order.total ?? 0);
  return Number.isFinite(val) ? val : 0;
}

async function moderateReviewInput(params: {
  userId: string;
  rating: number;
  comment: string;
}): Promise<{ allowed: boolean; reason?: string; flagged?: boolean }> {
  const cleanComment = params.comment.trim();
  if (!Number.isFinite(params.rating) || params.rating < 1 || params.rating > 5) {
    return { allowed: false, reason: "La calificación debe ser de 1 a 5 estrellas." };
  }
  if (cleanComment.length < 4) {
    return { allowed: false, reason: "El comentario es demasiado corto." };
  }

  try {
    const modModule: any = await import("../reviewModerationService");
    const service =
      modModule.reviewModerationService ||
      modModule.ReviewModerationService ||
      modModule.default;

    if (typeof service?.moderateReview === "function") {
      const result = await service.moderateReview({
        userId: params.userId,
        rating: params.rating,
        comment: cleanComment,
      });
      if (result && (result.approved === false || result.allowed === false)) {
        return {
          allowed: false,
          reason: result.reason || result.message || "La reseña no pasó el filtro de moderación.",
          flagged: Boolean(result.flagged),
        };
      }
    }
  } catch {
    // Si el servicio no expone moderateReview con esa firma, se aplican las reglas base abajo
  }

  const recentReviews = await db
    .select({ id: reviews.id, createdAt: reviews.createdAt })
    .from(reviews)
    .where(
      and(
        eq(reviews.userId, params.userId),
        gte(reviews.createdAt, new Date(Date.now() - 60 * 60 * 1000))
      )
    );

  if (recentReviews.length >= 5) {
    return {
      allowed: false,
      reason: "Alcanzaste el límite de reseñas por hora. Intentá más tarde.",
      flagged: true,
    };
  }

  return { allowed: true, flagged: false };
}

// Helper para obtener siempre el bar real activo del dueño y evitar bares fantasma ("Mi Bar")
async function resolveOwnerBusiness(ownerId: string, requestedBusinessId?: string) {
  if (requestedBusinessId) {
    const [found] = await db
      .select()
      .from(businesses)
      .where(and(eq(businesses.id, requestedBusinessId), eq(businesses.ownerId, ownerId)))
      .limit(1);
    return found || null;
  }

  const activeBusinesses = await db
    .select()
    .from(businesses)
    .where(and(eq(businesses.ownerId, ownerId), eq(businesses.isActive, true)))
    .orderBy(desc(businesses.createdAt));

  if (activeBusinesses.length > 0) {
    return (
      activeBusinesses.find((b) => b.name !== "Mi Bar" && Boolean(b.address?.trim())) ||
      activeBusinesses.find((b) => b.name !== "Mi Bar") ||
      activeBusinesses[0]
    );
  }

  const [fallbackBusiness] = await db
    .select()
    .from(businesses)
    .where(eq(businesses.ownerId, ownerId))
    .orderBy(desc(businesses.createdAt))
    .limit(1);

  return fallbackBusiness || null;
}

// Test route
router.get("/test", (req, res) => {
  res.json({ success: true, message: "Business routes working" });
});

// ==========================================
// 1. RUTAS PROTEGIDAS ESPECÍFICAS
// ==========================================

router.get("/my-businesses", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const ownerBusinesses = await db
      .select()
      .from(businesses)
      .where(and(eq(businesses.ownerId, req.user!.id), eq(businesses.isActive, true)));
    res.json({ success: true, businesses: ownerBusinesses });
  } catch (error: any) {
    console.error("My businesses error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/products", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);

    if (!business) {
      return res.json({ success: true, products: [], businessId: null });
    }

    const businessProducts = await db.select().from(products).where(eq(products.businessId, business.id));
    res.json({ success: true, products: businessProducts, businessId: business.id });
  } catch (error: any) {
    console.error("Products route error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/hours", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);
    if (!business) {
      return res.status(404).json({ error: "Business not found" });
    }

    let schedules = [];
    if (business.openingHours) {
      try {
        schedules = JSON.parse(business.openingHours);
      } catch (e) {
        schedules = [];
      }
    }
    res.json({ success: true, schedules });
  } catch (error: any) {
    console.error("Get hours error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.put("/hours", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const { schedules, businessId } = req.body;
    const requestedBusinessId = extractBusinessId(req, businessId);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);

    if (!business) {
      return res.status(404).json({ error: "Business not found" });
    }

    await db
      .update(businesses)
      .set({
        openingHours: JSON.stringify(schedules),
        updatedAt: new Date(),
      })
      .where(eq(businesses.id, business.id));

    console.log(`🕐 Horarios actualizados para ${business.name}`);
    res.json({ success: true, message: "Horarios guardados correctamente" });
  } catch (error: any) {
    console.error("Update hours error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/dashboard", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);

    if (!business) {
      return res.status(404).json({ error: "Business not found" });
    }

    const transactions = await db
      .select()
      .from(promotionTransactions)
      .where(eq(promotionTransactions.businessId, business.id))
      .orderBy(desc(promotionTransactions.createdAt));

    const menuOrders = normalizeRows(
      await db.execute(sql`
        SELECT id, status, total, productos_base, subtotal, created_at
        FROM orders
        WHERE business_id = ${business.id}
        ORDER BY created_at DESC
      `)
    ).filter((o: any) => String(o.status || "").toLowerCase() !== "cancelled");

    const pendingTransactions = transactions.filter(
      (t) => t.status === "pending" || t.status === "confirmed"
    );
    const pendingMenuOrders = menuOrders.filter((o: any) => {
      const st = String(o.status || "").toLowerCase();
      return st === "pending" || st === "confirmed" || st === "paid" || st === "preparing";
    });

    const today = new Date();
    const isToday = (d: any) => {
      if (!d) return false;
      const parsed = new Date(d);
      return !Number.isNaN(parsed.getTime()) && parsed.toDateString() === today.toDateString();
    };

    const todayTransactions = transactions.filter((t) => isToday(t.createdAt));
    const todayMenuOrders = menuOrders.filter((o: any) => isToday(o.created_at));

    const paidTransactions = todayTransactions.filter(
      (t) => t.status === "pending" || t.status === "confirmed" || t.status === "redeemed"
    );
    const todayRevenue =
      paidTransactions.reduce((sum, t) => sum + (Number(t.businessRevenue) || 0), 0) +
      todayMenuOrders.reduce((sum: number, o: any) => sum + getOrderAmountPesos(o), 0);

    const now = new Date();
    const activePromotions = await db
      .select()
      .from(promotions)
      .where(
        and(
          eq(promotions.businessId, business.id),
          eq(promotions.isActive, true),
          lte(promotions.startTime, now),
          gte(promotions.endTime, now)
        )
      );
    const activeFlash = activePromotions.filter((p) => p.type === "flash");
    const activeCommon = activePromotions.filter((p) => p.type === "common");

    const { CommissionService } = await import("../commissionService");
    const commissionDecimal = await CommissionService.getBusinessCommission(business.id);
    const platformCommission = commissionDecimal <= 1 ? commissionDecimal * 100 : commissionDecimal;

    const recentPromoOrders = transactions
      .filter((t) => t.status === "redeemed" || t.status === "pending" || t.status === "confirmed")
      .map((t) => ({
        id: t.id,
        status: t.status === "redeemed" ? "delivered" : "pending",
        subtotal: Number(t.amountPaid) || 0,
        customerName: "Cliente",
        createdAt: t.createdAt,
      }));

    const recentDirectOrders = menuOrders.map((o: any) => {
      const st = String(o.status || "pending").toLowerCase();
      return {
        id: o.id,
        status: st === "delivered" || st === "completed" ? "delivered" : "pending",
        subtotal: getOrderAmountPesos(o),
        customerName: "Cliente (Menú)",
        createdAt: o.created_at,
      };
    });

    const recentTransactions = [...recentPromoOrders, ...recentDirectOrders]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 10);

    res.json({
      success: true,
      dashboard: {
        business,
        isOpen: Boolean(business.isOpen),
        pendingOrders: Number(pendingTransactions.length + pendingMenuOrders.length) || 0,
        todayOrders: Number(todayTransactions.length + todayMenuOrders.length) || 0,
        todayRevenue: Number(todayRevenue) || 0,
        totalOrders: Number(transactions.length + menuOrders.length) || 0,
        recentOrders: recentTransactions,
        activePromotions: {
          total: Number(activePromotions.length) || 0,
          flash: Number(activeFlash.length) || 0,
          common: Number(activeCommon.length) || 0,
          flashList: activeFlash.map((p) => ({
            id: p.id,
            title: p.title,
            stock: Number(p.stock - p.stockConsumed) || 0,
          })),
          commonList: activeCommon.map((p) => ({
            id: p.id,
            title: p.title,
            stock: Number(p.stock - p.stockConsumed) || 0,
          })),
        },
        platformCommission: Number(platformCommission) || 0,
      },
    });
  } catch (error: any) {
    console.error("Dashboard error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/stats", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);

    if (!business) {
      return res.status(404).json({ error: "Business not found" });
    }

    const transactions = await db
      .select()
      .from(promotionTransactions)
      .where(eq(promotionTransactions.businessId, business.id))
      .orderBy(desc(promotionTransactions.createdAt));

    const menuOrders = normalizeRows(
      await db.execute(sql`
        SELECT id, status, total, productos_base, subtotal, created_at, delivered_at
        FROM orders
        WHERE business_id = ${business.id}
        ORDER BY created_at DESC
      `)
    );

    const redeemedTransactions = transactions.filter((t) => t.status === "redeemed");
    const paidTransactions = transactions.filter(
      (t) => t.status === "pending" || t.status === "confirmed" || t.status === "redeemed"
    );

    const activeMenuOrders = menuOrders.filter(
      (o: any) => String(o.status || "").toLowerCase() !== "cancelled"
    );
    const completedMenuOrders = activeMenuOrders.filter((o: any) => {
      const st = String(o.status || "").toLowerCase();
      return st === "confirmed" || st === "paid" || st === "delivered" || st === "completed";
    });

    const totalRevenue =
      paidTransactions.reduce((sum, t) => sum + (Number(t.businessRevenue) || 0), 0) +
      activeMenuOrders.reduce((sum: number, o: any) => sum + getOrderAmountPesos(o), 0);

    const today = new Date();
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const weekStart = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

    const todayRevenue =
      paidTransactions
        .filter((t) => new Date(t.createdAt) >= todayStart)
        .reduce((sum, t) => sum + (Number(t.businessRevenue) || 0), 0) +
      activeMenuOrders
        .filter((o: any) => new Date(o.created_at) >= todayStart)
        .reduce((sum: number, o: any) => sum + getOrderAmountPesos(o), 0);

    const weekRevenue =
      paidTransactions
        .filter((t) => new Date(t.createdAt) >= weekStart)
        .reduce((sum, t) => sum + (Number(t.businessRevenue) || 0), 0) +
      activeMenuOrders
        .filter((o: any) => new Date(o.created_at) >= weekStart)
        .reduce((sum: number, o: any) => sum + getOrderAmountPesos(o), 0);

    const monthRevenue =
      paidTransactions
        .filter((t) => new Date(t.createdAt) >= monthStart)
        .reduce((sum, t) => sum + (Number(t.businessRevenue) || 0), 0) +
      activeMenuOrders
        .filter((o: any) => new Date(o.created_at) >= monthStart)
        .reduce((sum: number, o: any) => sum + getOrderAmountPesos(o), 0);

    const totalCompletedCount = redeemedTransactions.length + completedMenuOrders.length;
    const totalActiveCount = paidTransactions.length + activeMenuOrders.length;
    const avgValue =
      totalCompletedCount > 0
        ? Math.round(totalRevenue / totalCompletedCount)
        : totalActiveCount > 0
        ? Math.round(totalRevenue / totalActiveCount)
        : 0;

    const topProductsResult = await db.execute(sql`
      SELECT p.title as name, COUNT(*) as quantity, SUM(pt.business_revenue) as revenue
      FROM promotion_transactions pt
      JOIN promotions p ON pt.promotion_id = p.id
      WHERE pt.business_id = ${business.id} AND pt.status = 'redeemed'
      GROUP BY p.id ORDER BY quantity DESC LIMIT 5
    `);
    const topProducts = normalizeRows(topProductsResult).map((p: any) => ({
      name: p.name,
      quantity: Number(p.quantity),
      revenue: Number(p.revenue),
    }));

    const cancelledCount =
      transactions.filter((t) => t.status === "cancelled").length +
      menuOrders.filter((o: any) => String(o.status || "").toLowerCase() === "cancelled").length;
    const allCount = transactions.length + menuOrders.length;
    const cancellationRate =
      allCount > 0 ? Math.round((cancelledCount / allCount) * 100) : 0;

    const hourlyStats = new Map<number, number>();
    redeemedTransactions.forEach((t) => {
      const hour = new Date(t.redeemedAt || t.createdAt).getHours();
      hourlyStats.set(hour, (hourlyStats.get(hour) || 0) + 1);
    });
    activeMenuOrders.forEach((o: any) => {
      const hour = new Date(o.created_at).getHours();
      hourlyStats.set(hour, (hourlyStats.get(hour) || 0) + 1);
    });
    const peakHours = Array.from(hourlyStats.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([hour, count]) => ({ hour, count }));

    const topUsersResult = await db.execute(sql`
      SELECT u.name, u.phone, COUNT(*) as redemptions, SUM(pt.amount_paid) as totalSpent
      FROM promotion_transactions pt
      JOIN users u ON pt.user_id = u.id
      WHERE pt.business_id = ${business.id} AND pt.status = 'redeemed'
      GROUP BY u.id ORDER BY redemptions DESC LIMIT 5
    `);
    const topUsers = normalizeRows(topUsersResult).map((u: any) => ({
      name: u.name,
      phone: u.phone,
      redemptions: Number(u.redemptions),
      totalSpent: Number(u.totalSpent),
    }));

    res.json({
      success: true,
      businessId: business.id,
      businessName: business.name,
      revenue: { today: todayRevenue, week: weekRevenue, month: monthRevenue, total: totalRevenue },
      orders: {
        total: allCount,
        completed: totalCompletedCount,
        cancelled: cancelledCount,
        avgValue,
      },
      topProducts,
      cancellationRate,
      peakHours,
      topUsers,
    });
  } catch (error: any) {
    console.error("Stats error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/promotions", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);
    if (!business) {
      return res.json({
        success: true,
        promotions: [],
        activePromotions: 0,
        flashPromotions: 0,
        commonPromotions: 0,
        totalStock: 0,
      });
    }

    const businessPromotions = await db
      .select()
      .from(promotions)
      .where(eq(promotions.businessId, business.id));

    const now = new Date();
    const activePromotions = businessPromotions.filter(
      (p) => p.isActive && new Date(p.endTime) > now
    );
    const flashPromotions = activePromotions.filter((p) => p.type === "flash");
    const commonPromotions = activePromotions.filter((p) => p.type === "common");
    const totalStock = activePromotions.reduce((sum, p) => sum + (p.stock || 0), 0);
    res.json({
      success: true,
      promotions: businessPromotions,
      activePromotions: activePromotions.length,
      flashPromotions: flashPromotions.length,
      commonPromotions: commonPromotions.length,
      totalStock,
    });
  } catch (error: any) {
    console.error("Promotions error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/limits", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);
    if (!business) return res.status(404).json({ error: "Business not found" });

    const productCount = await db
      .select()
      .from(products)
      .where(eq(products.businessId, business.id));
    const now = new Date();
    const activePromotions = await db
      .select()
      .from(promotions)
      .where(
        and(
          eq(promotions.businessId, business.id),
          eq(promotions.isActive, true),
          lte(promotions.startTime, now),
          gte(promotions.endTime, now)
        )
      );

    const activeFlash = activePromotions.filter((p) => p.type === "flash").length;
    const activeCommon = activePromotions.filter((p) => p.type === "common").length;

    const limits = {
      products: {
        current: productCount.length,
        max: 80,
        percentage: Math.round((productCount.length / 80) * 100),
        canAdd: productCount.length < 80,
      },
      flashPromotions: {
        current: activeFlash,
        max: 3,
        percentage: Math.round((activeFlash / 3) * 100),
        canAdd: activeFlash < 3,
      },
      commonPromotions: {
        current: activeCommon,
        max: 10,
        percentage: Math.round((activeCommon / 10) * 100),
        canAdd: activeCommon < 10,
      },
    };
    res.json({ success: true, limits });
  } catch (error: any) {
    console.error("Limits error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/wallet-stats", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const userBusinesses = await db
      .select()
      .from(businesses)
      .where(eq(businesses.ownerId, req.user!.id));
    if (userBusinesses.length === 0) return res.status(404).json({ error: "Business not found" });

    const businessIds = userBusinesses.map((b) => b.id);
    const allTransactions = await db
      .select()
      .from(promotionTransactions)
      .where(inArray(promotionTransactions.businessId, businessIds));

    const allMenuOrders = normalizeRows(
      await db.execute(sql`
        SELECT id, status, total, productos_base, subtotal
        FROM orders
        WHERE business_id IN (${sql.join(
          businessIds.map((id) => sql`${id}`),
          sql`, `
        )})
      `)
    ).filter((o: any) => String(o.status || "").toLowerCase() !== "cancelled");

    const paidTransactions = allTransactions.filter(
      (t) => t.status === "pending" || t.status === "confirmed" || t.status === "redeemed"
    );
    const totalEarnings =
      paidTransactions.reduce((sum, t) => sum + (Number(t.businessRevenue) || 0), 0) +
      allMenuOrders.reduce((sum: number, o: any) => sum + getOrderAmountPesos(o), 0);

    const pendingBalance =
      allTransactions
        .filter((t) => t.status === "pending" || t.status === "confirmed")
        .reduce((sum, t) => sum + (Number(t.businessRevenue) || 0), 0) +
      allMenuOrders
        .filter((o: any) => {
          const st = String(o.status || "").toLowerCase();
          return st === "pending" || st === "preparing";
        })
        .reduce((sum: number, o: any) => sum + getOrderAmountPesos(o), 0);

    const availableBalance =
      allTransactions
        .filter((t) => t.status === "redeemed")
        .reduce((sum, t) => sum + (Number(t.businessRevenue) || 0), 0) +
      allMenuOrders
        .filter((o: any) => {
          const st = String(o.status || "").toLowerCase();
          return st === "confirmed" || st === "paid" || st === "delivered" || st === "completed";
        })
        .reduce((sum: number, o: any) => sum + getOrderAmountPesos(o), 0);

    const requestedBusinessId = extractBusinessId(req);
    const activeTargetBusiness =
      userBusinesses.find((b) => b.id === requestedBusinessId) || userBusinesses[0];

    const { CommissionService } = await import("../commissionService");
    const commissionDecimal = await CommissionService.getBusinessCommission(activeTargetBusiness.id);
    const platformCommission = commissionDecimal <= 1 ? commissionDecimal * 100 : commissionDecimal;

    const totalTxCount = paidTransactions.length + allMenuOrders.length;

    res.json({
      success: true,
      stats: {
        totalEarnings,
        pendingBalance,
        availableBalance,
        platformCommission,
        totalTransactions: totalTxCount,
        thisMonthEarnings: totalEarnings,
        pendingPayouts: pendingBalance,
        averageOrderValue: totalTxCount > 0 ? totalEarnings / totalTxCount : 0,
      },
    });
  } catch (error: any) {
    console.error("Wallet stats error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/commission-info", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);
    if (!business) return res.status(404).json({ error: "Business not found" });

    const { ProgressiveCommissionService } = await import("../progressiveCommissionService");
    const commissionInfo = await ProgressiveCommissionService.getCommissionInfo(business.id);
    const registrationDate = new Date(business.createdAt);
    const now = new Date();
    const monthsDiff = Math.floor(
      (now.getTime() - registrationDate.getTime()) / (1000 * 60 * 60 * 24 * 30)
    );

    res.json({
      success: true,
      commission: commissionInfo,
      businessAge: { months: monthsDiff, registrationDate: business.createdAt },
    });
  } catch (error: any) {
    console.error("Commission info error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/payment-history", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const { filter } = req.query;
    const requestedBusinessId = extractBusinessId(req);
    const selectedSingleBusiness = requestedBusinessId
      ? await resolveOwnerBusiness(req.user!.id, requestedBusinessId)
      : null;

    const userBusinesses = selectedSingleBusiness
      ? [selectedSingleBusiness]
      : await db.select().from(businesses).where(eq(businesses.ownerId, req.user!.id));

    if (userBusinesses.length === 0) return res.json({ success: true, transactions: [] });

    const businessIds = userBusinesses.map((b) => b.id);
    let query = sql`
      SELECT pt.id, pt.status, pt.business_revenue, pt.created_at, p.title as promotion_title, u.name as customer_name, b.name as business_name
      FROM promotion_transactions pt
      LEFT JOIN promotions p ON pt.promotion_id = p.id
      LEFT JOIN users u ON pt.user_id = u.id
      LEFT JOIN businesses b ON pt.business_id = b.id
      WHERE pt.business_id IN (${sql.join(
        businessIds.map((id) => sql`${id}`),
        sql`, `
      )})
    `;
    if (filter === "sales") query = sql`${query} AND pt.status = 'redeemed'`;
    else if (filter === "pending") query = sql`${query} AND pt.status IN ('pending', 'confirmed')`;
    query = sql`${query} ORDER BY pt.created_at DESC`;
    const result: any = await db.execute(query);
    const allTransactions = normalizeRows(result);
    const mappedPromos = allTransactions.map((t: any) => ({
      id: t.id,
      status: t.status,
      businessRevenue: t.business_revenue || 0,
      createdAt: t.created_at,
      promotionTitle: t.promotion_title || "Promoción",
      customerName: t.customer_name || "Cliente",
      businessName: t.business_name || "Bar",
    }));

    const ordersResult: any = await db.execute(sql`
      SELECT o.id, o.status, o.productos_base, o.subtotal, o.total, o.created_at, u.name as customer_name, b.name as business_name
      FROM orders o
      LEFT JOIN users u ON o.user_id = u.id
      LEFT JOIN businesses b ON o.business_id = b.id
      WHERE o.business_id IN (${sql.join(
        businessIds.map((id) => sql`${id}`),
        sql`, `
      )})
      AND o.status != 'cancelled'
      ORDER BY o.created_at DESC
    `);
    const mappedOrders = normalizeRows(ordersResult)
      .filter((o: any) => {
        const st = String(o.status || "").toLowerCase();
        if (filter === "sales") {
          return st === "confirmed" || st === "paid" || st === "delivered" || st === "completed";
        }
        if (filter === "pending") {
          return st === "pending" || st === "preparing";
        }
        return true;
      })
      .map((o: any) => ({
        id: o.id,
        status: o.status,
        businessRevenue: getOrderAmountPesos(o),
        createdAt: o.created_at,
        promotionTitle: "Pedido de Menú",
        customerName: o.customer_name || "Cliente",
        businessName: o.business_name || "Bar",
      }));

    const combined = [...mappedPromos, ...mappedOrders].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    res.json({ success: true, transactions: combined });
  } catch (error: any) {
    console.error("Payment history error:", error);
    res.status(500).json({ error: error.message });
  }
});

// GET OWNER BAR PROFILE
router.get("/owner-profile", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);
    if (!business) return res.status(404).json({ error: "Business not found" });

    const businessProducts = await db
      .select()
      .from(products)
      .where(eq(products.businessId, business.id));
    res.json({ success: true, ...business, products: businessProducts });
  } catch (error: any) {
    console.error("Get business error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Create business route
router.post("/create", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const userBusinesses = await db
      .select()
      .from(businesses)
      .where(and(eq(businesses.ownerId, req.user!.id), eq(businesses.isActive, true)));

    if (userBusinesses.length >= 2) {
      return res
        .status(403)
        .json({ error: "Has alcanzado el límite máximo de 2 bares permitidos por cuenta." });
    }

    const { name, description, type, address, phone, image } = req.body;
    const businessId = uuidv4();
    const newBusiness = {
      id: businessId,
      name: name || "Mi Bar",
      description: description || "",
      type: type || "bar",
      address: address || "Buenos Aires, Argentina",
      phone: phone || "",
      image: image || "",
      latitude: "-34.6037",
      longitude: "-58.3816",
      ownerId: req.user!.id,
      isActive: true,
      isOpen: true,
      isVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await db.insert(businesses).values(newBusiness);
    res.json({ success: true, business: newBusiness });
  } catch (error: any) {
    console.error("Create business error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Create product route
router.post("/products", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const {
      name,
      category,
      price,
      description,
      image,
      isAvailable,
      businessId: bodyBusinessId,
    } = req.body;
    const requestedBusinessId = extractBusinessId(req, bodyBusinessId);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);

    if (!business) {
      return res.status(404).json({ error: "Primero debes crear tu negocio en Mis Negocios" });
    }

    const existingProducts = await db
      .select()
      .from(products)
      .where(eq(products.businessId, business.id));
    if (existingProducts.length >= 80) {
      return res.status(400).json({ error: "Máximo 80 productos por bar." });
    }

    const productId = uuidv4();
    const newProduct = {
      id: productId,
      businessId: business.id,
      name: name || "Nuevo Producto",
      category: category || "General",
      price: Number(price) || 0,
      description: description || "",
      image,
      isAvailable: isAvailable !== false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await db.insert(products).values(newProduct);
    res.json({ success: true, product: newProduct });
  } catch (error: any) {
    console.error("Create product error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Update business settings (isOpen toggle)
router.put("/settings", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const { isOpen, businessId } = req.body;
    const requestedBusinessId = extractBusinessId(req, businessId);
    const business = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);
    if (!business) return res.status(404).json({ error: "Business not found" });

    const nextIsOpen = Boolean(isOpen);

    await db
      .update(businesses)
      .set({ isOpen: nextIsOpen, updatedAt: new Date() })
      .where(eq(businesses.id, business.id));
    res.json({ success: true, isOpen: nextIsOpen });
  } catch (error: any) {
    console.error("Update settings error:", error);
    res.status(500).json({ error: error.message });
  }
});

// SMART UPSERT ROUTE (Única ruta PUT para /:id unificada)
router.put("/:id", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, address, phone, image, latitude, longitude } = req.body;

    console.log("📝 Procesando datos del bar para el usuario:", req.user!.id);

    const userBusinesses = await db
      .select()
      .from(businesses)
      .where(and(eq(businesses.ownerId, req.user!.id), eq(businesses.isActive, true)));

    const [existingBusiness] = await db
      .select()
      .from(businesses)
      .where(eq(businesses.id, id))
      .limit(1);

    if (!existingBusiness) {
      if (userBusinesses.length >= 2) {
        return res
          .status(403)
          .json({ error: "Has alcanzado el límite máximo de 2 bares permitidos por cuenta." });
      }

      console.log("✨ Creando el negocio por primera vez...");
      const newBusinessId = uuidv4();
      const insertData: any = {
        id: newBusinessId,
        name: name || "Mi Nuevo Bar",
        description: description || "",
        address: address || "",
        phone: phone || "",
        image: image || "",
        latitude: latitude !== undefined ? String(latitude) : null,
        longitude: longitude !== undefined ? String(longitude) : null,
        isActive: true,
        isOpen: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      insertData.ownerId = req.user!.id;

      await db.insert(businesses).values(insertData);
      const [newBusiness] = await db
        .select()
        .from(businesses)
        .where(eq(businesses.id, newBusinessId))
        .limit(1);

      console.log("✅ Bar creado exitosamente con ID:", newBusiness.id);
      return res.json({
        success: true,
        business: newBusiness,
        message: "Bar creado correctamente",
      });
    }

    console.log("🔄 El bar ya existe. Actualizando datos...");
    const updatedBusiness = {
      name: name !== undefined ? name : existingBusiness.name,
      description: description !== undefined ? description : existingBusiness.description,
      address: address !== undefined ? address : existingBusiness.address,
      phone: phone !== undefined ? phone : existingBusiness.phone,
      image: image !== undefined ? image : existingBusiness.image,
      latitude: latitude !== undefined ? String(latitude) : existingBusiness.latitude,
      longitude: longitude !== undefined ? String(longitude) : existingBusiness.longitude,
      updatedAt: new Date(),
    };

    await db.update(businesses).set(updatedBusiness).where(eq(businesses.id, existingBusiness.id));
    return res.json({
      success: true,
      business: { ...existingBusiness, ...updatedBusiness },
      message: "Bar actualizado correctamente",
    });
  } catch (error: any) {
    console.error("❌ Error en el guardado/creación del bar:", error);
    return res.status(500).json({ error: error.message });
  }
});

// Delete product route
router.delete("/products/:id", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const { id } = req.params;
    const [product] = await db.select().from(products).where(eq(products.id, id)).limit(1);
    if (!product) return res.status(404).json({ error: "Producto no encontrado" });

    const [business] = await db
      .select()
      .from(businesses)
      .where(eq(businesses.id, product.businessId))
      .limit(1);
    if (!business || business.ownerId !== req.user!.id) {
      return res.status(403).json({ error: "No tienes permiso para eliminar este producto" });
    }

    await db.delete(products).where(eq(products.id, id));
    res.json({ success: true, message: "Producto eliminado" });
  } catch (error: any) {
    console.error("Delete product error:", error);
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 🛠️ DELETE BUSINESS (RUTA DE ELIMINACIÓN CORREGIDA)
// ==========================================
router.delete("/:id", authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user!;

    const [business] = await db.select().from(businesses).where(eq(businesses.id, id)).limit(1);
    if (!business) {
      return res.status(404).json({ error: "El bar que intentas eliminar no existe" });
    }

    const isAdmin = user.role === "admin" || user.role === "super_admin";
    const isOwner = user.role === "business_owner" && business.ownerId === user.id;

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: "No tienes autorización para eliminar este bar." });
    }

    await db
      .update(businesses)
      .set({
        isActive: false,
        isOpen: false,
        updatedAt: new Date(),
      })
      .where(eq(businesses.id, id));

    console.log(`🗑️ Bar desactivado: ${business.name} (${id}) por usuario ${user.id}`);

    res.json({ success: true, message: "El bar fue eliminado con éxito del sistema" });
  } catch (error: any) {
    console.error("Delete business error:", error);
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 2. RUTAS PÚBLICAS, RESEÑAS Y DEBUG
// ==========================================

router.get("/:id/reviews", async (req, res) => {
  try {
    const { id } = req.params;
    const rows = await db
      .select({
        id: reviews.id,
        userId: reviews.userId,
        orderId: reviews.orderId,
        businessId: reviews.businessId,
        rating: reviews.rating,
        comment: reviews.comment,
        businessResponse: reviews.businessResponse,
        createdAt: reviews.createdAt,
        userName: users.name,
      })
      .from(reviews)
      .leftJoin(users, eq(reviews.userId, users.id))
      .where(and(eq(reviews.businessId, id), eq(reviews.approved, true)))
      .orderBy(desc(reviews.createdAt))
      .limit(30);

    res.json({ success: true, reviews: rows });
  } catch (error: any) {
    console.error("Get reviews error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.post("/:id/reviews", authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { rating, comment, orderId } = req.body || {};

    const [business] = await db
      .select()
      .from(businesses)
      .where(eq(businesses.id, id))
      .limit(1);

    if (!business) {
      return res.status(404).json({ error: "Business not found" });
    }

    const numericRating = Number(rating);
    const cleanComment = typeof comment === "string" ? comment.trim() : "";

    const moderation = await moderateReviewInput({
      userId: req.user!.id,
      rating: numericRating,
      comment: cleanComment,
    });

    if (!moderation.allowed) {
      return res.status(400).json({
        success: false,
        error: moderation.reason || "Reseña rechazada por moderación.",
      });
    }

    const reviewId = uuidv4();
    const resolvedOrderId =
      typeof orderId === "string" && orderId.trim() ? orderId.trim() : `direct-${uuidv4()}`;

    await db.insert(reviews).values({
      id: reviewId,
      userId: req.user!.id,
      orderId: resolvedOrderId,
      businessId: id,
      rating: numericRating,
      comment: cleanComment,
      approved: true,
      flagged: Boolean(moderation.flagged),
      createdAt: new Date(),
    });

    const approvedReviews = await db
      .select({ rating: reviews.rating })
      .from(reviews)
      .where(and(eq(reviews.businessId, id), eq(reviews.approved, true)));

    const totalCount = approvedReviews.length;
    const avgRating =
      totalCount > 0
        ? approvedReviews.reduce((sum, r) => sum + Number(r.rating || 0), 0) / totalCount
        : numericRating;

    // En schema-mysql.ts businesses.rating está en escala 0-50 (0.0-5.0 * 10)
    const scaledRating = Math.round(avgRating * 10);

    await db
      .update(businesses)
      .set({
        rating: scaledRating,
        totalRatings: totalCount,
        updatedAt: new Date(),
      })
      .where(eq(businesses.id, id));

    const [reviewer] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, req.user!.id))
      .limit(1);

    res.json({
      success: true,
      review: {
        id: reviewId,
        businessId: id,
        userId: req.user!.id,
        userName: reviewer?.name || "Cliente",
        rating: numericRating,
        comment: cleanComment,
        createdAt: new Date().toISOString(),
      },
      rating: scaledRating,
      totalRatings: totalCount,
    });
  } catch (error: any) {
    console.error("Create review error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/debug-commission-test", async (req, res) => {
  try {
    const commissionResult: any = await db.execute(
      sql`SELECT platform_commission FROM business_commissions WHERE business_id = 'bar_test_001' LIMIT 1`
    );
    const rows = normalizeRows(commissionResult);
    const platformCommissionValue = rows[0]?.platform_commission;
    const calculated = platformCommissionValue ? parseFloat(platformCommissionValue) : 30;
    res.json({
      success: true,
      businessId: "bar_test_001",
      rawResult: commissionResult,
      calculated,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get("/debug-commission", authenticateToken, async (req, res) => {
  try {
    const requestedBusinessId = extractBusinessId(req);
    const userBusiness = await resolveOwnerBusiness(req.user!.id, requestedBusinessId);
    if (!userBusiness) return res.json({ error: "No business found" });

    const commissionResult: any = await db.execute(
      sql`SELECT platform_commission FROM business_commissions WHERE business_id = ${userBusiness.id} LIMIT 1`
    );
    const rows = normalizeRows(commissionResult);
    const platformCommissionValue = rows[0]?.platform_commission;
    const calculated = platformCommissionValue ? parseFloat(platformCommissionValue) : 30;
    res.json({
      success: true,
      businessId: userBusiness.id,
      businessName: userBusiness.name,
      calculated,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Public route to list all businesses
router.get("/", async (req, res) => {
  try {
    const { lat, lng, radius } = req.query;
    const allBusinesses = await db
      .select()
      .from(businesses)
      .where(eq(businesses.isActive, true));
    const now = new Date();

    const enrichedBusinesses = await Promise.all(
      allBusinesses.map(async (business) => {
        const isOpen = Boolean(business.isOpen);
        const flashPromos = await db
          .select()
          .from(promotions)
          .where(
            and(
              eq(promotions.businessId, business.id),
              eq(promotions.type, "flash"),
              eq(promotions.isActive, true),
              lte(promotions.startTime, now),
              gte(promotions.endTime, now)
            )
          );
        const hasFlashPromo = isOpen && flashPromos.length > 0;
        let distance = null;

        if (lat && lng) {
          const R = 6371;
          const dLat = ((Number(business.latitude) - Number(lat)) * Math.PI) / 180;
          const dLon = ((Number(business.longitude) - Number(lng)) * Math.PI) / 180;
          const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos((Number(lat) * Math.PI) / 180) *
              Math.cos((Number(business.latitude) * Math.PI) / 180) *
              Math.sin(dLon / 2) *
              Math.sin(dLon / 2);
          const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          distance = R * c;
        }

        if (radius && distance && distance > Number(radius)) return null;
        return {
          ...business,
          hasFlashPromo,
          flashPromoCount: isOpen ? flashPromos.length : 0,
          distance,
          openingSoon: false,
          timeUntilOpen: null,
          isOpen,
        };
      })
    );
    res.json({ success: true, businesses: enrichedBusinesses.filter((b) => b !== null) });
  } catch (error: any) {
    console.error("List businesses error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/featured", async (req, res) => {
  try {
    const featuredBusinesses = await db
      .select()
      .from(businesses)
      .where(eq(businesses.isActive, true))
      .limit(10);
    res.json({ success: true, businesses: featuredBusinesses });
  } catch (error: any) {
    console.error("Featured businesses error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/:id/menu", async (req, res) => {
  try {
    const { id } = req.params;
    const [business] = await db
      .select()
      .from(businesses)
      .where(eq(businesses.id, id))
      .limit(1);
    if (!business) return res.status(404).json({ error: "Business not found" });

    const allProducts = await db.select().from(products).where(eq(products.businessId, id));
    const menuByCategory: Record<string, any[]> = {};
    allProducts.forEach((product) => {
      const category = product.category || "Otros";
      if (!menuByCategory[category]) menuByCategory[category] = [];
      menuByCategory[category].push(product);
    });

    res.json({
      success: true,
      business: {
        id: business.id,
        name: business.name,
        address: business.address,
        phone: business.phone,
      },
      menu: menuByCategory,
      totalProducts: allProducts.length,
    });
  } catch (error: any) {
    console.error("Get menu error:", error);
    res.status(500).json({ error: error.message });
  }
});

router.get("/:id/future-promotions", async (req, res) => {
  try {
    const { id } = req.params;
    const [business] = await db
      .select()
      .from(businesses)
      .where(eq(businesses.id, id))
      .limit(1);
    if (!business) return res.status(404).json({ error: "Business not found" });

    const now = new Date();
    const futurePromotions = await db
      .select()
      .from(promotions)
      .where(
        and(
          eq(promotions.businessId, id),
          eq(promotions.isActive, true),
          gte(promotions.startTime, now)
        )
      )
      .orderBy(promotions.startTime);

    res.json({
      success: true,
      promotions: futurePromotions,
      total: futurePromotions.length,
    });
  } catch (error: any) {
    console.error("Get future promotions error:", error);
    res.status(500).json({ error: error.message });
  }
});

// GET BUSINESS BY ID (Debe quedar estrictamente al final)
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const [business] = await db
      .select()
      .from(businesses)
      .where(eq(businesses.id, id))
      .limit(1);
    if (!business) return res.status(404).json({ error: "Business not found" });

    const businessProducts = await db.select().from(products).where(eq(products.businessId, id));
    res.json({ success: true, business: { ...business, products: businessProducts } });
  } catch (error: any) {
    console.error("Get business error:", error);
    res.status(500).json({ error: error.message });
  }
});

export default router;