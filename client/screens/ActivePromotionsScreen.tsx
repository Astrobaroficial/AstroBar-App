import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  ActivityIndicator,
  RefreshControl,
  Linking,
  Alert,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation, useRoute } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import * as Haptics from "expo-haptics";
import QRCode from "react-native-qrcode-svg";

import { ThemedText } from "@/components/ThemedText";
import { Button } from "@/components/Button";
import { useTheme } from "@/hooks/useTheme";
import { Spacing, BorderRadius, AstroBarColors } from "@/constants/theme";
import { RootStackParamList } from "@/navigation/RootStackNavigator";
import { apiRequest } from "@/lib/query-client";
import { useUnifiedCart } from "@/contexts/UnifiedCartContext";

type ActivePromotionsScreenNavigationProp = NativeStackNavigationProp<RootStackParamList>;

export default function ActivePromotionsScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const navigation = useNavigation<ActivePromotionsScreenNavigationProp>();
  const route = useRoute<any>();
  const businessId = route.params?.businessId;
  const { addItem, currentBusinessId } = useUnifiedCart();

  const [activeTransaction, setActiveTransaction] = useState<any>(null);
  const [businessPromotions, setBusinessPromotions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [timeLeft, setTimeLeft] = useState(0);
  const [canCancel, setCanCancel] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isPaying, setIsPaying] = useState(false);

  const autoPaymentTriggeredRef = useRef<string | null>(null);
  const isPayingRef = useRef(false);
  const isCancellingRef = useRef(false);

  useEffect(() => {
    isPayingRef.current = isPaying;
  }, [isPaying]);

  useEffect(() => {
    isCancellingRef.current = isCancelling;
  }, [isCancelling]);

  const loadActivePromotion = useCallback(async () => {
    try {
      const response = await apiRequest("GET", "/api/promotions/transactions/my");
      const data = await response.json();

      if (data.success && Array.isArray(data.transactions)) {
        const currentActive = data.transactions.find(
          (t: any) => t.status === "pending" || t.status === "confirmed"
        );
        setActiveTransaction(currentActive || null);
      }
    } catch (error) {
      console.error("Error loading active promotion:", error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const loadBusinessPromotions = useCallback(async () => {
    try {
      const response = await apiRequest("GET", `/api/promotions?businessId=${businessId}`);
      const data = await response.json();

      if (data.success && Array.isArray(data.promotions)) {
        setBusinessPromotions(data.promotions);
      }
    } catch (error) {
      console.error("Error loading business promotions:", error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [businessId]);

  useEffect(() => {
    if (businessId) {
      loadBusinessPromotions();
    } else {
      loadActivePromotion();
    }
  }, [businessId, loadBusinessPromotions, loadActivePromotion]);

  const handlePayNow = useCallback(
    async (txOverride?: any, isAutoFromTimer = false) => {
      const tx = txOverride || activeTransaction;
      if (!tx?.id) return;
      if (tx.status !== "pending") return;
      if (isPayingRef.current || isCancellingRef.current) return;

      if (isAutoFromTimer) {
        if (autoPaymentTriggeredRef.current === tx.id) return;
        autoPaymentTriggeredRef.current = tx.id;
      }

      setIsPaying(true);
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {}

      try {
        const response = await apiRequest("POST", "/api/mp/create-payment", {
          transactionId: tx.id,
        });
        const data = await response.json();

        const checkoutUrl = data?.initPoint || data?.init_point;
        if (data?.success && checkoutUrl) {
          const canOpen = await Linking.canOpenURL(checkoutUrl);
          if (canOpen) {
            await Linking.openURL(checkoutUrl);
          } else {
            Alert.alert(
              "Enlace de pago listo",
              "No se pudo abrir automáticamente Mercado Pago. Reintentá o abrí el enlace."
            );
          }
        } else {
          if (isAutoFromTimer) {
            autoPaymentTriggeredRef.current = null;
          }
          Alert.alert(
            "No se pudo iniciar el pago",
            data?.error || "Intentá pagar nuevamente."
          );
        }
      } catch (error: any) {
        if (isAutoFromTimer) {
          autoPaymentTriggeredRef.current = null;
        }
        Alert.alert(
          "Error al generar el pago",
          error?.message || "No se pudo conectar con Mercado Pago."
        );
      } finally {
        setIsPaying(false);
      }
    },
    [activeTransaction]
  );

  useEffect(() => {
    if (!activeTransaction) {
      setTimeLeft(0);
      setCanCancel(false);
      return;
    }

    if (activeTransaction.status !== "pending") {
      setTimeLeft(0);
      setCanCancel(false);
      return;
    }

    const deadlineMs = activeTransaction.canCancelUntil
      ? new Date(activeTransaction.canCancelUntil).getTime()
      : Date.now();
    const initialSeconds = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));

    setTimeLeft(initialSeconds);
    setCanCancel(initialSeconds > 0);

    if (initialSeconds <= 0) {
      handlePayNow(activeTransaction, true);
      return;
    }

    const timer = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          setCanCancel(false);
          handlePayNow(activeTransaction, true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [activeTransaction, handlePayNow]);

  const handleRefresh = () => {
    setRefreshing(true);
    if (businessId) {
      loadBusinessPromotions();
    } else {
      loadActivePromotion();
    }
  };

  const handleCancel = async () => {
    if (!activeTransaction || activeTransaction.status !== "pending") return;

    setIsCancelling(true);
    autoPaymentTriggeredRef.current = activeTransaction.id;
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}

    try {
      const response = await apiRequest(
        "POST",
        `/api/promotions/transactions/${activeTransaction.id}/cancel`
      );
      const data = await response.json();

      if (data.success) {
        try {
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } catch {}
        Alert.alert("Promoción cancelada", "La promoción fue cancelada exitosamente.");
        loadActivePromotion();
      } else {
        Alert.alert("No se pudo cancelar", data?.error || "Error al cancelar");
      }
    } catch (error: any) {
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      } catch {}
      Alert.alert("Error", error?.message || "Error al cancelar");
    } finally {
      setIsCancelling(false);
    }
  };

  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: theme.background }]}>
        <ActivityIndicator size="large" color={AstroBarColors.primary} />
      </View>
    );
  }

  if (businessId) {
    return (
      <View style={[styles.container, { backgroundColor: theme.background }]}>
        <View
          style={[
            styles.header,
            { paddingTop: insets.top + Spacing.md, backgroundColor: AstroBarColors.primary },
          ]}
        >
          <Pressable onPress={() => navigation.goBack()}>
            <Feather name="arrow-left" size={24} color="#FFFFFF" />
          </Pressable>
          <ThemedText type="h3" style={{ color: "#FFFFFF" }}>
            Promociones
          </ThemedText>
          <View style={{ width: 24 }} />
        </View>
        <ScrollView
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        >
          <View style={{ padding: Spacing.lg }}>
            {businessPromotions.length === 0 ? (
              <View style={{ alignItems: "center", paddingVertical: Spacing.xl * 2 }}>
                <Feather name="tag" size={64} color={theme.textSecondary} />
                <ThemedText type="h3" style={{ marginTop: Spacing.lg }}>
                  Sin promociones activas
                </ThemedText>
              </View>
            ) : (
              businessPromotions.map((promo) => {
                const canAdd = !currentBusinessId || currentBusinessId === businessId;
                return (
                  <Pressable
                    key={promo.id}
                    onPress={() => {
                      if (!canAdd) {
                        Alert.alert("Aviso", "Solo podés agregar promociones del mismo bar");
                        return;
                      }
                      try {
                        addItem({
                          id: `promo-${promo.id}`,
                          type: "promotion",
                          name: promo.title,
                          price: promo.promoPrice,
                          businessId: businessId,
                          businessName: promo.businessName || "Bar",
                          image: promo.image,
                          promotionId: promo.id,
                          originalPrice: promo.originalPrice,
                        });
                        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                        Alert.alert("Listo", "Promoción agregada al carrito");
                      } catch (error: any) {
                        Alert.alert("Error", error.message);
                      }
                    }}
                    style={[
                      styles.promoCard,
                      {
                        backgroundColor: theme.card,
                        marginBottom: Spacing.md,
                        padding: Spacing.lg,
                        borderRadius: 12,
                        opacity: canAdd ? 1 : 0.5,
                      },
                    ]}
                  >
                    <ThemedText type="h3">{promo.title}</ThemedText>
                    <ThemedText style={{ color: theme.textSecondary, marginTop: Spacing.sm }}>
                      {promo.description}
                    </ThemedText>
                    <View
                      style={{
                        flexDirection: "row",
                        marginTop: Spacing.md,
                        gap: Spacing.sm,
                        alignItems: "center",
                      }}
                    >
                      <ThemedText
                        style={{ textDecorationLine: "line-through", color: theme.textSecondary }}
                      >
                        ${Number(promo.originalPrice || 0).toLocaleString("es-AR")}
                      </ThemedText>
                      <ThemedText type="h3" style={{ color: "#4CAF50" }}>
                        ${Number(promo.promoPrice || 0).toLocaleString("es-AR")}
                      </ThemedText>
                    </View>
                    <View
                      style={{
                        marginTop: Spacing.md,
                        backgroundColor: AstroBarColors.primary,
                        paddingVertical: Spacing.sm,
                        borderRadius: 8,
                        alignItems: "center",
                      }}
                    >
                      <ThemedText style={{ color: "#FFFFFF", fontWeight: "700" }}>
                        AGREGAR AL CARRITO
                      </ThemedText>
                    </View>
                  </Pressable>
                );
              })
            )}
          </View>
        </ScrollView>
      </View>
    );
  }

  if (!activeTransaction) {
    return (
      <LinearGradient
        colors={[theme.gradientStart || "#1A1A2E", theme.gradientEnd || "#16213E"]}
        style={styles.container}
      >
        <View style={[styles.header, { paddingTop: insets.top + Spacing.md }]}>
          <Pressable onPress={() => navigation.navigate("Home" as never)}>
            <Feather name="arrow-left" size={24} color="#FFFFFF" />
          </Pressable>
          <ThemedText type="h3" style={{ color: "#FFFFFF" }}>
            Promoción Activa
          </ThemedText>
          <View style={{ width: 24 }} />
        </View>

        <View style={styles.emptyContainer}>
          <Feather name="inbox" size={64} color={theme.textSecondary} />
          <ThemedText type="h3" style={styles.emptyTitle}>
            No hay promoción activa
          </ThemedText>
          <ThemedText type="body" style={styles.emptyText}>
            Aceptá una promoción para verla aquí
          </ThemedText>
          <Button onPress={() => navigation.navigate("MainTabs")} style={styles.emptyButton}>
            Ver Bares
          </Button>
        </View>
      </LinearGradient>
    );
  }

  const promotion = activeTransaction.promotion;
  const business = activeTransaction.business;
  const isPendingPayment = activeTransaction.status === "pending";
  const amountValue = Number(activeTransaction.amountPaid || 0);

  return (
    <LinearGradient
      colors={[theme.gradientStart || "#1A1A2E", theme.gradientEnd || "#16213E"]}
      style={styles.container}
    >
      <View style={[styles.header, { paddingTop: insets.top + Spacing.md }]}>
        <Pressable onPress={() => navigation.navigate("Home" as never)}>
          <Feather name="arrow-left" size={24} color="#FFFFFF" />
        </Pressable>
        <ThemedText type="h3" style={{ color: "#FFFFFF" }}>
          Promoción Activa
        </ThemedText>
        <Pressable onPress={handleRefresh}>
          <Feather name="refresh-cw" size={24} color="#FFFFFF" />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor="#FFFFFF" />
        }
      >
        {/* QR Code */}
        <View style={[styles.qrCard, { backgroundColor: "#FFFFFF" }]}>
          <QRCode
            value={activeTransaction.qrCode}
            size={220}
            backgroundColor="#FFFFFF"
            color="#000000"
          />
          <ThemedText type="h3" style={styles.qrCode}>
            {activeTransaction.qrCode}
          </ThemedText>
        </View>

        {/* Details */}
        <View style={[styles.card, { backgroundColor: theme.card }]}>
          <View style={styles.detailRow}>
            <Feather name="zap" size={20} color="#FFD700" />
            <View style={styles.detailContent}>
              <ThemedText type="small" style={{ color: theme.textSecondary }}>
                Promoción
              </ThemedText>
              <ThemedText type="body" style={{ fontWeight: "600" }}>
                {promotion?.title || "Promoción"}
              </ThemedText>
            </View>
          </View>

          <View style={styles.detailRow}>
            <Feather name="map-pin" size={20} color={AstroBarColors.primary} />
            <View style={styles.detailContent}>
              <ThemedText type="small" style={{ color: theme.textSecondary }}>
                Bar
              </ThemedText>
              <ThemedText type="body" style={{ fontWeight: "600" }}>
                {business?.name || "Bar"}
              </ThemedText>
            </View>
          </View>

          <View style={styles.detailRow}>
            <Feather name="dollar-sign" size={20} color="#4CAF50" />
            <View style={styles.detailContent}>
              <ThemedText type="small" style={{ color: theme.textSecondary }}>
                {isPendingPayment ? "Monto a pagar" : "Total pagado"}
              </ThemedText>
              <ThemedText type="h3" style={{ color: "#4CAF50" }}>
                ${amountValue.toLocaleString("es-AR")}
              </ThemedText>
            </View>
          </View>
        </View>

        {/* Cancel Timer */}
        {canCancel && isPendingPayment && (
          <View style={[styles.cancelCard, { backgroundColor: "rgba(244, 67, 54, 0.1)" }]}>
            <View style={styles.cancelTimer}>
              <ThemedText type="h3" style={{ color: "#F44336" }}>
                {timeLeft}s
              </ThemedText>
            </View>
            <View style={{ flex: 1 }}>
              <ThemedText type="small" style={{ color: "#F44336" }}>
                Podés cancelar en los próximos {timeLeft} segundos. Al llegar a 0s se inicia el pago
                automáticamente (o podés tocar "Pagar igual").
              </ThemedText>
            </View>
          </View>
        )}

        {/* Info */}
        <View style={[styles.infoCard, { backgroundColor: "rgba(255, 215, 0, 0.1)" }]}>
          <Feather name="info" size={20} color="#FFD700" />
          <ThemedText type="small" style={styles.infoText}>
            {isPendingPayment
              ? 'Tocá "Pagar igual" para pagar ahora sin esperar los 60s. Una vez aprobado el pago, mostrá este QR en el bar para canjear y sumar 10 puntos.'
              : "Mostrá este QR al personal del bar para canjear tu promoción. Ganarás 10 puntos automáticamente."}
          </ThemedText>
        </View>

        {/* Pay Now Button */}
        {isPendingPayment && (
          <Button
            onPress={() => handlePayNow(activeTransaction, false)}
            disabled={isPaying || isCancelling}
            style={[styles.payButton, { backgroundColor: "#22C55E" }]}
          >
            {isPaying ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              `PAGAR IGUAL ($${amountValue.toLocaleString("es-AR")})`
            )}
          </Button>
        )}

        {/* Cancel Button */}
        <Button
          onPress={handleCancel}
          disabled={isCancelling || isPaying || !isPendingPayment || !canCancel}
          style={[
            styles.cancelButton,
            { backgroundColor: canCancel && isPendingPayment ? "#F44336" : "#666" },
          ]}
        >
          {isCancelling ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : !isPendingPayment ? (
            "PAGO CONFIRMADO / CANJEADA"
          ) : canCancel ? (
            "CANCELAR PROMOCIÓN"
          ) : (
            "CANCELAR (TIEMPO EXPIRADO)"
          )}
        </Button>
      </ScrollView>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.md,
    width: "100%",
  },
  scrollContent: {
    padding: Spacing.xl,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: Spacing.xl,
  },
  emptyTitle: {
    marginTop: Spacing.lg,
    marginBottom: Spacing.sm,
  },
  emptyText: {
    textAlign: "center",
    color: "#999999",
    marginBottom: Spacing.xl,
  },
  emptyButton: {
    minWidth: 200,
  },
  qrCard: {
    borderRadius: BorderRadius.xl,
    padding: Spacing.xl,
    alignItems: "center",
    marginBottom: Spacing.xl,
  },
  qrCode: {
    marginTop: Spacing.lg,
    color: "#000000",
    fontWeight: "800",
    letterSpacing: 2,
  },
  card: {
    borderRadius: BorderRadius.xl,
    padding: Spacing.xl,
    marginBottom: Spacing.lg,
    gap: Spacing.lg,
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.md,
  },
  detailContent: {
    flex: 1,
  },
  cancelCard: {
    flexDirection: "row",
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    marginBottom: Spacing.lg,
    alignItems: "center",
    gap: Spacing.md,
  },
  cancelTimer: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: "rgba(244, 67, 54, 0.2)",
    justifyContent: "center",
    alignItems: "center",
  },
  infoCard: {
    flexDirection: "row",
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    marginBottom: Spacing.xl,
    gap: Spacing.sm,
  },
  infoText: {
    flex: 1,
    color: "#FFD700",
  },
  payButton: {
    height: 56,
    marginBottom: Spacing.md,
  },
  cancelButton: {
    height: 56,
  },
  promoCard: {},
});