import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  Linking,
  Platform,
  Modal,
  TextInput,
  ActivityIndicator,
  Alert,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRoute, useNavigation, RouteProp } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Feather } from "@expo/vector-icons";
import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";

import { ThemedText } from "@/components/ThemedText";
import { ThemedView } from "@/components/ThemedView";
import { Badge } from "@/components/Badge";
import { CartButton } from "@/components/CartButton";
import { useTheme } from "@/hooks/useTheme";
import { useAuth } from "@/contexts/AuthContext";
import { Spacing, BorderRadius, Shadows } from "@/constants/theme";
import { Business, Product } from "@/types";
import { RootStackParamList } from "@/navigation/RootStackNavigator";
import { apiRequest } from "@/lib/query-client";

type BusinessDetailRouteProp = RouteProp<RootStackParamList, "BusinessDetail">;
type BusinessDetailNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  "BusinessDetail"
>;

interface ReviewItem {
  id: string;
  userName?: string;
  user_name?: string;
  rating: number;
  comment?: string;
  createdAt?: string;
  created_at?: string;
}

export default function BusinessDetailScreen() {
  const insets = useSafeAreaInsets();
  const route = useRoute<BusinessDetailRouteProp>();
  const navigation = useNavigation<BusinessDetailNavigationProp>();
  const { theme } = useTheme();
  const styles = getStyles(theme);
  const { user } = useAuth();

  const { businessId } = route.params;
  const [isLoading, setIsLoading] = useState(true);
  const [business, setBusiness] = useState<Business | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [promotions, setPromotions] = useState<any[]>([]);
  const [futurePromotions, setFuturePromotions] = useState<any[]>([]);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);

  // Estado del modal de reseña
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [reviewRating, setReviewRating] = useState<number>(5);
  const [reviewComment, setReviewComment] = useState("");
  const [submittingReview, setSubmittingReview] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const response = await apiRequest("GET", `/api/businesses/${businessId}`);
      const data = await response.json();

      if (data.success && data.business) {
        let rawDesc = data.business.description || "";
        if (rawDesc.toLowerCase().includes("amburgueza")) {
          rawDesc = rawDesc.replace(/amburgueza/i, "Hamburguesas y Combos Premium");
        }

        const rawRating = Number(data.business.rating || 0);
        const normalizedRating =
          rawRating > 50 ? Number((rawRating / 100).toFixed(1)) : Number((rawRating / 10).toFixed(1));

        const adaptedBusiness: Business = {
          id: data.business.id,
          name: data.business.name,
          description: rawDesc,
          type: data.business.type || "restaurant",
          profileImage:
            data.business.image ||
            "https://images.unsplash.com/photo-1517248135467-4c7edcad34c4",
          bannerImage:
            data.business.coverImage ||
            data.business.image ||
            "https://images.unsplash.com/photo-1517248135467-4c7edcad34c4",
          rating: normalizedRating,
          reviewCount: data.business.totalRatings || 0,
          deliveryTime: "Retiro en local",
          deliveryFee: 0,
          minimumOrder: 0,
          isOpen: data.business.isOpen || false,
          openingHours: [],
          address: data.business.address || "Buenos Aires, Argentina",
          phone: data.business.phone || "",
          categories: data.business.categories ? data.business.categories.split(",") : [],
          acceptsCash: true,
          featured: data.business.isFeatured || false,
        };

        const adaptedProducts: Product[] = (data.business.products || []).map((p: any) => ({
          id: p.id,
          name: p.name,
          description: p.description || "",
          price: p.price || 0,
          image:
            p.image ||
            "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400",
          category: p.category || "General",
          isAvailable: p.isAvailable === true || p.isAvailable === 1,
          available: p.isAvailable === true || p.isAvailable === 1,
          businessId: p.businessId,
        }));

        setBusiness(adaptedBusiness);
        setProducts(adaptedProducts);
      } else {
        setBusiness(null);
        setProducts([]);
      }

      try {
        const promosResponse = await apiRequest(
          "GET",
          `/api/promotions?businessId=${businessId}`
        );
        const promosData = await promosResponse.json();
        if (promosData.success) {
          setPromotions(promosData.promotions || []);
        }
      } catch {
        setPromotions([]);
      }

      try {
        const futurePromosResponse = await apiRequest(
          "GET",
          `/api/business/${businessId}/future-promotions`
        );
        const futurePromosData = await futurePromosResponse.json();
        if (futurePromosData.success) {
          setFuturePromotions(futurePromosData.promotions || []);
        }
      } catch {
        setFuturePromotions([]);
      }

      try {
        const reviewsResponse = await apiRequest(
          "GET",
          `/api/businesses/${businessId}/reviews`
        );
        const reviewsData = await reviewsResponse.json();
        if (reviewsData.success && Array.isArray(reviewsData.reviews)) {
          setReviews(reviewsData.reviews);
        }
      } catch {
        // Mantiene la vista estable si aún no hay reseñas
      }
    } catch (error) {
      console.error("Error loading business:", error);
      setBusiness(null);
      setProducts([]);
    } finally {
      setIsLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const categories = useMemo(() => {
    return [...new Set(products.map((p) => p.category))];
  }, [products]);

  const handleCall = () => {
    if (business?.phone) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      Linking.openURL(`tel:${business.phone}`);
    }
  };

  const handleWhatsApp = () => {
    if (business?.phone) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      const phone = business.phone.replace(/\D/g, "");
      Linking.openURL(`https://wa.me/${phone}`);
    }
  };

  const handleOpenReviewModal = () => {
    if (!user) {
      Alert.alert("Iniciá sesión", "Necesitás tener una cuenta iniciada para dejar una reseña.");
      return;
    }
    setReviewRating(5);
    setReviewComment("");
    setShowReviewModal(true);
  };

  const handleSubmitReview = async () => {
    if (!business) return;
    if (!reviewComment.trim() || reviewComment.trim().length < 4) {
      Alert.alert("Comentario muy corto", "Escribí un breve comentario sobre tu experiencia.");
      return;
    }

    setSubmittingReview(true);
    try {
      const response = await apiRequest("POST", `/api/businesses/${business.id}/reviews`, {
        rating: reviewRating,
        comment: reviewComment.trim(),
        userId: user?.id,
      });
      const data = await response.json();

      if (data.success || response.ok) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setShowReviewModal(false);
        setReviewComment("");
        await loadData();
        Alert.alert("¡Gracias!", "Tu reseña se publicó correctamente.");
      } else {
        Alert.alert(
          "No se pudo publicar",
          data.error || data.reason || "Revisá el contenido de tu reseña."
        );
      }
    } catch (error: any) {
      Alert.alert("Error", error?.message || "No se pudo enviar la reseña.");
    } finally {
      setSubmittingReview(false);
    }
  };

  if (!business && !isLoading) {
    return (
      <ThemedView style={styles.container}>
        <View style={styles.notFound}>
          <ThemedText type="h2">Negocio no encontrado</ThemedText>
        </View>
      </ThemedView>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: "#05080f" }]}>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.bannerContainer}>
          {business ? (
            <Image
              source={{ uri: business.bannerImage }}
              style={styles.banner}
              contentFit="cover"
            />
          ) : (
            <View style={[styles.banner, { backgroundColor: "rgba(255,255,255,0.05)" }]} />
          )}
          <Pressable onPress={() => navigation.goBack()} style={styles.backButton}>
            <Feather name="arrow-left" size={22} color="#00f2fe" />
          </Pressable>
        </View>

        {business ? (
          <>
            <View style={styles.profileSection}>
              <View style={styles.profileImageContainer}>
                <Image
                  source={{ uri: business.profileImage }}
                  style={styles.profileImage}
                  contentFit="cover"
                />
              </View>
              <View style={styles.businessInfo}>
                <ThemedText type="h2" style={styles.businessNameText}>
                  {business.name}
                </ThemedText>
                <View style={styles.ratingRow}>
                  <Feather name="star" size={14} color="#ffd700" />
                  <ThemedText type="body" style={styles.rating}>
                    {business.rating}
                  </ThemedText>
                  <ThemedText type="small" style={{ color: "#64748b", fontWeight: "600" }}>
                    ({business.reviewCount} reseñas)
                  </ThemedText>
                  <Pressable onPress={handleOpenReviewModal} style={styles.reviewPillButton}>
                    <Feather name="edit-3" size={12} color="#00f2fe" />
                    <ThemedText type="small" style={styles.reviewPillText}>
                      Reseñar
                    </ThemedText>
                  </Pressable>
                </View>
                <View style={styles.badgeRow}>
                  <Badge
                    text={business.isOpen ? "Abierto" : "Cerrado"}
                    variant={business.isOpen ? "success" : "error"}
                  />
                  <Badge
                    text={business.type === "market" ? "⚡ Mercado" : "🪐 Bar & Resto"}
                    variant="secondary"
                  />
                </View>
              </View>
            </View>

            <View style={styles.infoCard}>
              <ThemedText type="body" style={styles.descriptionText}>
                {business.description}
              </ThemedText>
              <View style={styles.infoRow}>
                <View style={styles.pickupPill}>
                  <Feather name="shopping-bag" size={14} color="#00f2fe" />
                  <ThemedText type="small" style={styles.pickupPillText}>
                    Modalidad: Retiro en local (Take Away)
                  </ThemedText>
                </View>
              </View>

              <View style={styles.contactRow}>
                <Pressable onPress={handleCall} style={styles.contactButtonCall}>
                  <Feather name="phone" size={16} color="#00f2fe" />
                  <ThemedText type="small" style={styles.contactButtonCallText}>
                    Llamar
                  </ThemedText>
                </Pressable>

                <Pressable onPress={handleWhatsApp} style={styles.contactButtonWA}>
                  <Feather name="message-circle" size={16} color="#FFF" />
                  <ThemedText type="small" style={styles.contactButtonWAText}>
                    WhatsApp
                  </ThemedText>
                </Pressable>
              </View>
            </View>

            <View style={styles.actionButtonsContainer}>
              <Pressable
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  navigation.navigate("ActivePromotions" as any, { businessId: business.id });
                }}
                style={({ pressed }) => [styles.buttonWrapper, pressed && { opacity: 0.85 }]}
              >
                <LinearGradient
                  colors={["rgba(255, 215, 0, 0.25)", "rgba(255, 140, 0, 0.08)"]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={[styles.menuButtonCyber, { borderColor: "rgba(255, 215, 0, 0.5)" }]}
                >
                  <Feather name="zap" size={18} color="#FFD700" style={styles.buttonIconLeft} />
                  <ThemedText style={[styles.menuButtonTextCyber, { color: "#FFD700" }]}>
                    Ver Promociones
                  </ThemedText>
                  <Feather name="chevron-right" size={18} color="#FFD700" />
                </LinearGradient>
              </Pressable>

              <Pressable
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  navigation.navigate("BarMenu" as any, { businessId: business.id });
                }}
                style={({ pressed }) => [styles.buttonWrapper, pressed && { opacity: 0.85 }]}
              >
                <LinearGradient
                  colors={["rgba(0, 242, 254, 0.2)", "rgba(168, 85, 247, 0.08)"]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={[styles.menuButtonCyber, { borderColor: "rgba(0, 242, 254, 0.45)" }]}
                >
                  <Feather name="book-open" size={18} color="#00f2fe" style={styles.buttonIconLeft} />
                  <ThemedText style={[styles.menuButtonTextCyber, { color: "#00f2fe" }]}>
                    Ver Menú Completo
                  </ThemedText>
                  <Feather name="chevron-right" size={18} color="#00f2fe" />
                </LinearGradient>
              </Pressable>
            </View>

            {/* SECCIÓN DE RESEÑAS */}
            <View style={styles.reviewsSection}>
              <View style={styles.reviewsHeader}>
                <ThemedText type="h3" style={{ color: "#FFF", fontWeight: "800" }}>
                  Reseñas ({business.reviewCount})
                </ThemedText>
                <Pressable onPress={handleOpenReviewModal} style={styles.writeReviewBtn}>
                  <Feather name="star" size={14} color="#05080f" />
                  <ThemedText type="small" style={styles.writeReviewBtnText}>
                    Dejar reseña
                  </ThemedText>
                </Pressable>
              </View>

              {reviews.length > 0 ? (
                reviews.map((rev) => (
                  <View key={rev.id} style={styles.reviewCard}>
                    <View style={styles.reviewCardTop}>
                      <ThemedText type="body" style={{ color: "#FFF", fontWeight: "700" }}>
                        {rev.userName || rev.user_name || "Cliente"}
                      </ThemedText>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                        <Feather name="star" size={13} color="#ffd700" />
                        <ThemedText type="small" style={{ color: "#ffd700", fontWeight: "800" }}>
                          {rev.rating}/5
                        </ThemedText>
                      </View>
                    </View>
                    {rev.comment ? (
                      <ThemedText type="small" style={{ color: "#cbd5e1", marginTop: 4 }}>
                        {rev.comment}
                      </ThemedText>
                    ) : null}
                  </View>
                ))
              ) : (
                <View style={styles.reviewEmptyCard}>
                  <ThemedText type="small" style={{ color: "#94a3b8", textAlign: "center" }}>
                    Todavía no hay comentarios visibles. ¡Sé el primero en dejar tu reseña!
                  </ThemedText>
                </View>
              )}
            </View>
          </>
        ) : null}
      </ScrollView>

      {/* MODAL PARA DEJAR RESEÑA */}
      <Modal
        visible={showReviewModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowReviewModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <ThemedText type="h3" style={{ color: "#FFF", fontWeight: "800", textAlign: "center" }}>
              Calificar {business?.name}
            </ThemedText>

            <View style={styles.starsSelector}>
              {[1, 2, 3, 4, 5].map((starValue) => {
                const active = starValue <= reviewRating;
                return (
                  <Pressable
                    key={starValue}
                    onPress={() => {
                      setReviewRating(starValue);
                      Haptics.selectionAsync();
                    }}
                    style={styles.starBtn}
                  >
                    <Feather
                      name="star"
                      size={28}
                      color={active ? "#ffd700" : "#475569"}
                    />
                  </Pressable>
                );
              })}
            </View>

            <TextInput
              style={styles.reviewInput}
              placeholder="Contá cómo fue tu experiencia..."
              placeholderTextColor="#64748b"
              value={reviewComment}
              onChangeText={setReviewComment}
              multiline
              numberOfLines={3}
              maxLength={400}
            />

            <View style={styles.modalActions}>
              <Pressable
                style={[styles.modalBtn, styles.cancelBtn]}
                onPress={() => setShowReviewModal(false)}
                disabled={submittingReview}
              >
                <ThemedText type="small" style={{ color: "#cbd5e1", fontWeight: "700" }}>
                  Cancelar
                </ThemedText>
              </Pressable>

              <Pressable
                style={[styles.modalBtn, styles.submitBtn, submittingReview && { opacity: 0.6 }]}
                onPress={handleSubmitReview}
                disabled={submittingReview}
              >
                {submittingReview ? (
                  <ActivityIndicator size="small" color="#05080f" />
                ) : (
                  <ThemedText type="small" style={{ color: "#05080f", fontWeight: "900" }}>
                    Publicar
                  </ThemedText>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <CartButton onPress={() => navigation.navigate("OrderCart")} />
    </View>
  );
}

const getStyles = (theme: any) =>
  StyleSheet.create({
    container: { flex: 1 },
    scrollView: { flex: 1 },
    scrollContent: { paddingBottom: Spacing["6xl"] + Spacing["3xl"] },
    notFound: { flex: 1, justifyContent: "center", alignItems: "center" },
    bannerContainer: { position: "relative" },
    banner: { width: "100%", height: 200 },
    backButton: {
      position: "absolute",
      top: 50,
      left: Spacing.lg,
      width: 40,
      height: 40,
      borderRadius: 20,
      justifyContent: "center",
      alignItems: "center",
      backgroundColor: "rgba(5, 8, 15, 0.75)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.1)",
    },
    profileSection: {
      flexDirection: "row",
      paddingHorizontal: Spacing.lg,
      marginTop: -40,
      marginBottom: Spacing.md,
    },
    profileImageContainer: {
      width: 84,
      height: 84,
      borderRadius: 42,
      borderWidth: 2.5,
      borderColor: "#00f2fe",
      overflow: "hidden",
      backgroundColor: "#05080f",
      ...Shadows.md,
      shadowColor: "#00f2fe",
    },
    profileImage: { width: "100%", height: "100%" },
    businessInfo: { flex: 1, marginLeft: Spacing.md, marginTop: Spacing["4xl"] },
    businessNameText: {
      color: "#FFF",
      fontWeight: "900",
      textShadowColor: "rgba(0, 242, 254, 0.25)",
      textShadowRadius: 6,
    },
    ratingRow: { flexDirection: "row", alignItems: "center", marginTop: 4, gap: 4, flexWrap: "wrap" },
    rating: { fontWeight: "800", marginRight: 2, color: "#FFF", fontSize: 14 },
    reviewPillButton: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      marginLeft: 6,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: BorderRadius.full,
      backgroundColor: "rgba(0, 242, 254, 0.12)",
      borderWidth: 1,
      borderColor: "rgba(0, 242, 254, 0.35)",
    },
    reviewPillText: { color: "#00f2fe", fontWeight: "700", fontSize: 11 },
    badgeRow: { flexDirection: "row", gap: Spacing.sm, marginTop: Spacing.sm },
    infoCard: {
      marginHorizontal: Spacing.lg,
      padding: Spacing.lg,
      borderRadius: BorderRadius.lg,
      marginBottom: Spacing.xl,
      backgroundColor: "rgba(15, 23, 42, 0.45)",
      borderWidth: 1.5,
      borderColor: "rgba(255,255,255,0.06)",
    },
    descriptionText: { color: "#cbd5e1", fontWeight: "500", lineHeight: 19 },
    infoRow: { flexDirection: "row", alignItems: "center", marginTop: Spacing.md, flexWrap: "wrap" },
    pickupPill: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: "rgba(0, 242, 254, 0.1)",
      paddingVertical: 6,
      paddingHorizontal: 10,
      borderRadius: BorderRadius.sm,
      borderWidth: 1,
      borderColor: "rgba(0, 242, 254, 0.2)",
    },
    pickupPillText: {
      color: "#00f2fe",
      marginLeft: 6,
      fontWeight: "700",
    },
    contactRow: { flexDirection: "row", gap: Spacing.md, marginTop: Spacing.lg },
    contactButtonCall: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      height: 42,
      borderRadius: BorderRadius.md,
      backgroundColor: "rgba(0, 242, 254, 0.08)",
      borderWidth: 1,
      borderColor: "rgba(0, 242, 254, 0.25)",
    },
    contactButtonCallText: { color: "#00f2fe", marginLeft: Spacing.xs, fontWeight: "700" },
    contactButtonWA: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      height: 42,
      borderRadius: BorderRadius.md,
      backgroundColor: "#128C7E",
      borderWidth: 1,
      borderColor: "#25D366",
    },
    contactButtonWAText: { color: "#FFFFFF", marginLeft: Spacing.xs, fontWeight: "700" },
    actionButtonsContainer: {
      paddingHorizontal: Spacing.lg,
      gap: Spacing.md,
      marginTop: Spacing.xs,
    },
    buttonWrapper: {
      width: "100%",
      borderRadius: BorderRadius.xl,
      overflow: "hidden",
      ...Shadows.md,
    },
    menuButtonCyber: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      height: 58,
      borderWidth: 1.5,
      borderRadius: BorderRadius.xl,
      paddingHorizontal: Spacing.xl,
      backgroundColor: "rgba(11, 17, 30, 0.6)",
    },
    buttonIconLeft: {
      marginRight: 2,
    },
    menuButtonTextCyber: {
      fontFamily: Platform.OS === "ios" ? "Helvetica Neue" : "sans-serif",
      fontWeight: "900",
      fontSize: 15,
      letterSpacing: 0.6,
      flex: 1,
      textAlign: "center",
      includeFontPadding: false,
      textAlignVertical: "center",
    },
    reviewsSection: {
      marginHorizontal: Spacing.lg,
      marginTop: Spacing.xl,
    },
    reviewsHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: Spacing.md,
    },
    writeReviewBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      backgroundColor: "#00f2fe",
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: BorderRadius.full,
    },
    writeReviewBtnText: { color: "#05080f", fontWeight: "800", fontSize: 12 },
    reviewCard: {
      padding: Spacing.md,
      borderRadius: BorderRadius.md,
      backgroundColor: "rgba(15, 23, 42, 0.55)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.06)",
      marginBottom: Spacing.sm,
    },
    reviewCardTop: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
    },
    reviewEmptyCard: {
      padding: Spacing.lg,
      borderRadius: BorderRadius.md,
      backgroundColor: "rgba(15, 23, 42, 0.35)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.06)",
    },
    modalOverlay: {
      flex: 1,
      backgroundColor: "rgba(5, 8, 15, 0.85)",
      justifyContent: "center",
      alignItems: "center",
      padding: 20,
    },
    modalCard: {
      width: "100%",
      maxWidth: 400,
      backgroundColor: "#0b111e",
      borderRadius: BorderRadius.xl,
      padding: 20,
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.12)",
    },
    starsSelector: {
      flexDirection: "row",
      justifyContent: "center",
      gap: 8,
      marginVertical: 16,
    },
    starBtn: { padding: 4 },
    reviewInput: {
      backgroundColor: "rgba(5, 8, 15, 0.5)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.12)",
      borderRadius: BorderRadius.md,
      padding: 12,
      color: "#FFF",
      fontSize: 14,
      minHeight: 80,
      textAlignVertical: "top",
      marginBottom: 16,
    },
    modalActions: { flexDirection: "row", gap: 12 },
    modalBtn: {
      flex: 1,
      height: 42,
      borderRadius: BorderRadius.full,
      justifyContent: "center",
      alignItems: "center",
    },
    cancelBtn: {
      backgroundColor: "rgba(255,255,255,0.08)",
      borderWidth: 1,
      borderColor: "rgba(255,255,255,0.12)",
    },
    submitBtn: { backgroundColor: "#00f2fe" },
  });