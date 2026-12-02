import React, { useState, useEffect } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  ActivityIndicator,
  RefreshControl,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import * as Haptics from "expo-haptics";

import { ThemedText } from "@/components/ThemedText";
import { useTheme } from "@/hooks/useTheme";
import { Spacing, BorderRadius, AstroBarColors } from "@/constants/theme";
import { apiRequest } from "@/lib/query-client";

interface UnifiedHistoryItem {
  id: string;
  kind: "promotion" | "menu_order";
  title: string;
  subtitle?: string;
  businessName: string;
  status: string;
  codeLabel: string;
  amountPesos: number;
  createdAt: string;
  raw: any;
}

export default function HistoryScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const navigation = useNavigation<any>();

  const [historyItems, setHistoryItems] = useState<UnifiedHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    loadHistory();
  }, []);

  const loadHistory = async () => {
    try {
      const [promoRes, ordersRes] = await Promise.allSettled([
        apiRequest("GET", "/api/promotions/transactions/my"),
        apiRequest("GET", "/api/orders/my"),
      ]);

      const combined: UnifiedHistoryItem[] = [];

      if (promoRes.status === "fulfilled") {
        const promoData = await promoRes.value.json();
        if (promoData.success && Array.isArray(promoData.transactions)) {
          for (const t of promoData.transactions) {
            combined.push({
              id: t.id,
              kind: "promotion",
              title: t.promotion?.title || "Promoción",
              businessName: t.business?.name || "Bar",
              status: t.status || "pending",
              codeLabel: t.qrCode || t.id.slice(0, 8).toUpperCase(),
              amountPesos: (Number(t.amountPaid) || 0) / 100,
              createdAt: t.createdAt,
              raw: t,
            });
          }
        }
      }

      if (ordersRes.status === "fulfilled") {
        const ordersData = await ordersRes.value.json();
        if (ordersData.success && Array.isArray(ordersData.orders)) {
          for (const o of ordersData.orders) {
            const parsedItems = Array.isArray(o.items) ? o.items : [];
            const itemsSummary = parsedItems
              .map((it: any) => `${it.quantity || 1}x ${it.productName || it.name || "Producto"}`)
              .join(", ");

            combined.push({
              id: o.id,
              kind: "menu_order",
              title: itemsSummary || "Pedido de Menú",
              subtitle: o.delivery_address || o.business_address || undefined,
              businessName: o.business_name || "Bar",
              status: o.status || "pending",
              codeLabel: `PED-${String(o.id).slice(0, 6).toUpperCase()}`,
              amountPesos: Number(o.total ?? o.subtotal ?? 0),
              createdAt: o.created_at || o.createdAt,
              raw: o,
            });
          }
        }
      }

      combined.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

      setHistoryItems(combined);
    } catch (error) {
      console.error("Error loading history:", error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const handleRefresh = () => {
    setRefreshing(true);
    loadHistory();
  };

  const getStatusColor = (status: string, kind: "promotion" | "menu_order") => {
    switch (status) {
      case "redeemed":
      case "delivered":
      case "completed":
      case "confirmed":
      case "paid":
        return "#4CAF50";
      case "preparing":
        return "#2196F3";
      case "pending":
        return "#FFD700";
      case "cancelled":
        return "#F44336";
      case "expired":
        return "#999999";
      default:
        return kind === "menu_order" ? "#FFD700" : theme.textSecondary;
    }
  };

  const getStatusText = (status: string, kind: "promotion" | "menu_order") => {
    switch (status) {
      case "redeemed":
        return "Canjeado";
      case "delivered":
      case "completed":
        return "Entregado";
      case "confirmed":
      case "paid":
        return kind === "menu_order" ? "Pagado" : "Confirmado";
      case "preparing":
        return "En preparación";
      case "pending":
        return "Pendiente";
      case "cancelled":
        return "Cancelado";
      case "expired":
        return "Expirado";
      default:
        return status;
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case "redeemed":
      case "delivered":
      case "completed":
      case "confirmed":
      case "paid":
        return "check-circle";
      case "preparing":
        return "loader";
      case "pending":
        return "clock";
      case "cancelled":
        return "x-circle";
      case "expired":
        return "alert-circle";
      default:
        return "circle";
    }
  };

  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: theme.background }]}>
        <ActivityIndicator size="large" color={AstroBarColors.primary} />
      </View>
    );
  }

  return (
    <LinearGradient
      colors={[theme.gradientStart || "#1A1A2E", theme.gradientEnd || "#16213E"]}
      style={styles.container}
    >
      <View style={[styles.header, { paddingTop: insets.top + Spacing.md }]}>
        <Pressable onPress={() => navigation.goBack()}>
          <Feather name="arrow-left" size={24} color="#FFFFFF" />
        </Pressable>
        <ThemedText type="h3" style={{ color: "#FFFFFF" }}>
          Historial
        </ThemedText>
        <Pressable onPress={handleRefresh}>
          <Feather name="refresh-cw" size={24} color="#FFFFFF" />
        </Pressable>
      </View>

      {historyItems.length === 0 ? (
        <View style={styles.emptyContainer}>
          <Feather name="inbox" size={64} color={theme.textSecondary} />
          <ThemedText type="h3" style={styles.emptyTitle}>
            Sin historial
          </ThemedText>
          <ThemedText type="body" style={styles.emptyText}>
            Aún no has realizado compras ni canjeado promociones
          </ThemedText>
        </View>
      ) : (
        <ScrollView
          style={{ width: "100%" }}
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor="#FFFFFF" />
          }
        >
          {historyItems.map((item) => {
            const statusColor = getStatusColor(item.status, item.kind);
            const statusText = getStatusText(item.status, item.kind);
            const statusIcon = getStatusIcon(item.status);
            const date = new Date(item.createdAt);
            const isPromo = item.kind === "promotion";

            return (
              <Pressable
                key={`${item.kind}-${item.id}`}
                onPress={() => {
                  Haptics.selectionAsync();
                  if (isPromo && item.status === "pending") {
                    navigation.navigate("PromotionQR", { transactionId: item.id });
                  }
                }}
                style={[styles.card, { backgroundColor: theme.card }]}
              >
                <View style={styles.cardHeader}>
                  <View style={styles.headerBadgesLeft}>
                    <View style={[styles.statusBadge, { backgroundColor: `${statusColor}20` }]}>
                      <Feather name={statusIcon as any} size={14} color={statusColor} />
                      <ThemedText type="caption" style={[styles.statusText, { color: statusColor }]}>
                        {statusText}
                      </ThemedText>
                    </View>
                    <View
                      style={[
                        styles.typeBadge,
                        {
                          backgroundColor: isPromo
                            ? "rgba(255, 215, 0, 0.12)"
                            : "rgba(76, 175, 80, 0.14)",
                        },
                      ]}
                    >
                      <ThemedText
                        type="caption"
                        style={{
                          fontSize: 10,
                          fontWeight: "700",
                          color: isPromo ? "#FFD700" : "#4CAF50",
                        }}
                      >
                        {isPromo ? "PROMO" : "MENÚ"}
                      </ThemedText>
                    </View>
                  </View>

                  <ThemedText type="caption" style={{ color: theme.textSecondary }}>
                    {!Number.isNaN(date.getTime())
                      ? date.toLocaleDateString("es-AR", { day: "2-digit", month: "short" })
                      : ""}
                  </ThemedText>
                </View>

                <View style={styles.cardContent}>
                  <View
                    style={[
                      styles.iconContainer,
                      {
                        backgroundColor: isPromo
                          ? "rgba(255, 215, 0, 0.1)"
                          : "rgba(76, 175, 80, 0.12)",
                      },
                    ]}
                  >
                    <Feather
                      name={isPromo ? "zap" : "shopping-bag"}
                      size={24}
                      color={isPromo ? "#FFD700" : "#4CAF50"}
                    />
                  </View>
                  <View style={styles.cardInfo}>
                    <ThemedText type="body" style={styles.promoTitle}>
                      {item.title}
                    </ThemedText>
                    <View style={styles.businessRow}>
                      <Feather name="map-pin" size={12} color={theme.textSecondary} />
                      <ThemedText type="small" style={{ color: theme.textSecondary, marginLeft: 4 }}>
                        {item.businessName}
                      </ThemedText>
                    </View>
                  </View>
                </View>

                <View style={styles.cardFooter}>
                  <View style={styles.qrCodeBadge}>
                    <Feather name="hash" size={12} color={theme.textSecondary} />
                    <ThemedText type="caption" style={{ color: theme.textSecondary, marginLeft: 4 }}>
                      {item.codeLabel}
                    </ThemedText>
                  </View>
                  <View style={styles.amountBadge}>
                    <ThemedText type="body" style={{ fontWeight: "700", color: "#4CAF50" }}>
                      ${item.amountPesos.toFixed(2)}
                    </ThemedText>
                  </View>
                </View>

                {isPromo && item.status === "redeemed" && (
                  <View style={styles.pointsBadge}>
                    <Feather name="award" size={14} color="#FFD700" />
                    <ThemedText
                      type="caption"
                      style={{ color: "#FFD700", marginLeft: 4, fontWeight: "700" }}
                    >
                      +10 puntos
                    </ThemedText>
                  </View>
                )}
              </Pressable>
            );
          })}
        </ScrollView>
      )}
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
    padding: Spacing.lg,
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
  },
  card: {
    borderRadius: BorderRadius.xl,
    padding: Spacing.lg,
    marginBottom: Spacing.md,
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: Spacing.md,
  },
  headerBadgesLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: BorderRadius.sm,
    gap: 4,
  },
  typeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: BorderRadius.sm,
  },
  statusText: {
    fontWeight: "700",
    fontSize: 11,
  },
  cardContent: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: Spacing.md,
    gap: Spacing.md,
  },
  iconContainer: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: "center",
    alignItems: "center",
  },
  cardInfo: {
    flex: 1,
  },
  promoTitle: {
    fontWeight: "600",
    marginBottom: 4,
  },
  businessRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  cardFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  qrCodeBadge: {
    flexDirection: "row",
    alignItems: "center",
  },
  amountBadge: {
    flexDirection: "row",
    alignItems: "center",
  },
  pointsBadge: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: Spacing.sm,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: "rgba(255, 215, 0, 0.2)",
  },
});