// Redeem promotion with QR code (business owner scans)
router.post("/redeem", authenticateToken, requireRole("business_owner"), async (req, res) => {
  try {
    const { promotionTransactions, userPoints, businesses } = await import("@shared/schema-mysql");
    const { db } = await import("../db");
    const { eq } = await import("drizzle-orm");

    const cleanCode = String(req.body?.qrCode || "").trim().toUpperCase();
    const requestedBusinessId =
      typeof req.body?.businessId === "string" ? req.body.businessId.trim() : "";

    if (!cleanCode) {
      return res.status(400).json({ success: false, error: "Código QR inválido" });
    }

    const [transaction] = await db
      .select({
        id: promotionTransactions.id,
        userId: promotionTransactions.userId,
        businessId: promotionTransactions.businessId,
        status: promotionTransactions.status,
      })
      .from(promotionTransactions)
      .where(eq(promotionTransactions.qrCode, cleanCode))
      .limit(1);

    if (!transaction) {
      return res.status(404).json({ success: false, error: "Código QR inválido" });
    }

    const ownerBusinesses = await db
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.ownerId, req.user!.id));

    const ownsBusiness = ownerBusinesses.some((b) => b.id === transaction.businessId);
    if (!ownsBusiness) {
      return res
        .status(403)
        .json({ success: false, error: "Este código QR pertenece a otro negocio" });
    }

    if (requestedBusinessId && transaction.businessId !== requestedBusinessId) {
      return res
        .status(400)
        .json({ success: false, error: "Este código QR no corresponde al negocio seleccionado" });
    }

    const currentStatus = String(transaction.status || "").toLowerCase();
    if (currentStatus === "redeemed") {
      return res.status(400).json({ success: false, error: "Esta promoción ya fue canjeada" });
    }

    if (currentStatus === "cancelled") {
      return res.status(400).json({ success: false, error: "Esta promoción fue cancelada" });
    }

    if (currentStatus !== "pending" && currentStatus !== "confirmed") {
      return res
        .status(400)
        .json({ success: false, error: "Esta promoción no está disponible para canje" });
    }

    await db
      .update(promotionTransactions)
      .set({
        status: "redeemed",
        redeemedAt: new Date(),
      })
      .where(eq(promotionTransactions.id, transaction.id));

    const [existingPoints] = await db
      .select({
        id: userPoints.id,
        totalPoints: userPoints.totalPoints,
        promotionsRedeemed: userPoints.promotionsRedeemed,
      })
      .from(userPoints)
      .where(eq(userPoints.userId, transaction.userId))
      .limit(1);

    if (existingPoints) {
      const newTotal = Number(existingPoints.totalPoints || 0) + 10;
      const newRedeemed = Number(existingPoints.promotionsRedeemed || 0) + 1;

      let newLevel = "copper";
      if (newTotal >= 1000) newLevel = "platinum";
      else if (newTotal >= 500) newLevel = "gold";
      else if (newTotal >= 250) newLevel = "silver";
      else if (newTotal >= 100) newLevel = "bronze";

      await db
        .update(userPoints)
        .set({
          totalPoints: newTotal,
          promotionsRedeemed: newRedeemed,
          currentLevel: newLevel,
        })
        .where(eq(userPoints.userId, transaction.userId));
    } else {
      await db.insert(userPoints).values({
        id: uuidv4(),
        userId: transaction.userId,
        totalPoints: 10,
        promotionsRedeemed: 1,
        currentLevel: "copper",
      });
    }

    return res.json({
      success: true,
      message: "Promoción canjeada exitosamente. El cliente ganó 10 puntos.",
    });
  } catch (error: any) {
    console.error("Error redeeming promotion:", error);
    return res
      .status(500)
      .json({ success: false, error: error?.message || "Error interno al canjear QR" });
  }
});