import React, { useState, useEffect, useRef, memo } from "react";
import {
  View,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  Dimensions,
  Platform,
  Image,
  Linking,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Feather } from "@expo/vector-icons";
import * as Location from "expo-location";
import * as Haptics from "expo-haptics";
import MapView, { Marker, PROVIDER_GOOGLE, Polyline } from "react-native-maps";
import Svg, { Circle } from "react-native-svg";

import { ThemedText } from "@/components/ThemedText";
import { useTheme } from "@/hooks/useTheme";
import { useAuth } from "@/contexts/AuthContext";
import { Spacing, BorderRadius, AstroBarColors } from "@/constants/theme";
import { RootStackParamList } from "@/navigation/RootStackNavigator";
import { apiRequest } from "@/lib/query-client";

type MapScreenNavigationProp = NativeStackNavigationProp<RootStackParamList>;

const { width, height } = Dimensions.get("window");

const isBarOpenNow = (bar: any): boolean => {
  if (typeof bar?.isOpen === "boolean") return bar.isOpen;
  if (typeof bar?.isActive === "boolean") return bar.isActive;
  return false;
};

const getPinStateImage = (bar: any, isOpen: boolean, showFlashBolt: boolean) => {
  if (showFlashBolt && bar.hasFlashPromo && isOpen) {
    return require("@/assets/Images/pin-hot.png");
  }
  if (isOpen) {
    return require("@/assets/Images/pin-open.png");
  }
  return require("@/assets/Images/pin-open.png");
};

// ==========================================
// COMPONENTE MARCADOR DE BARES
// ==========================================
const TrackedMarker = memo(
  ({
    bar,
    showFlashBolt,
    onPress,
  }: {
    bar: any;
    showFlashBolt: boolean;
    onPress: () => void;
  }) => {
    const isOpen = isBarOpenNow(bar);
    const hasActiveFlash = Boolean(showFlashBolt && bar.hasFlashPromo && isOpen);
    const [tracksViewChanges, setTracksViewChanges] = useState(true);

    useEffect(() => {
      setTracksViewChanges(true);
      const timer = setTimeout(() => {
        if (Platform.OS === "android") {
          setTracksViewChanges(false);
        }
      }, 300);
      return () => clearTimeout(timer);
    }, [isOpen, hasActiveFlash]);

    let markerZIndex = 1;
    if (isOpen) markerZIndex = 10;
    if (hasActiveFlash) markerZIndex = 100;

    return (
      <Marker
        coordinate={{
          latitude: parseFloat(bar.latitude),
          longitude: parseFloat(bar.longitude),
        }}
        onPress={onPress}
        anchor={{ x: 0.5, y: 0.5 }}
        tracksViewChanges={Platform.OS === "ios" ? false : tracksViewChanges}
        zIndex={markerZIndex}
      >
        <View style={styles.markerWrapper}>
          <Image
            source={getPinStateImage(bar, isOpen, showFlashBolt)}
            style={[
              { width: 32, height: 32 },
              !isOpen && { tintColor: "#788396", opacity: 0.72 },
            ]}
            resizeMode="contain"
            onLoad={() => {
              if (Platform.OS === "android") {
                setTimeout(() => setTracksViewChanges(false), 200);
              }
            }}
          />
          {hasActiveFlash && (
            <View style={styles.flashBoltBadge}>
              <Feather name="zap" size={12} color="#05080f" />
            </View>
          )}
        </View>
      </Marker>
    );
  }
);

// ==========================================
// COMPONENTE MARCADOR DE USUARIO (SVG)
// ==========================================
const TrackedUserMarker = memo(({ coordinate }: { coordinate: any }) => {
  const [tracksViewChanges, setTracksViewChanges] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => {
      setTracksViewChanges(false);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  return (
    <Marker
      coordinate={coordinate}
      anchor={{ x: 0.5, y: 0.5 }}
      tracksViewChanges={Platform.OS === "ios" ? false : tracksViewChanges}
      zIndex={999}
    >
      <Svg width="30" height="30" viewBox="0 0 30 30">
        <Circle cx="15" cy="15" r="14" fill="#FFFFFF" />
        <Circle cx="15" cy="15" r="11" fill={AstroBarColors.primary} />
        <Circle cx="15" cy="15" r="4" fill="#FFFFFF" />
      </Svg>
    </Marker>
  );
});

export default function MapScreenNative() {
  const { theme } = useTheme();
  const { user } = useAuth();
  const navigation = useNavigation<MapScreenNavigationProp>();
  const mapRef = useRef<MapView>(null);

  // Solo usuarios normales ven el rayito de promo flash en el mapa
  const isStandardCustomer = !user?.role || user.role === "customer";

  const [isLoading, setIsLoading] = useState(true);
  const [location, setLocation] = useState<any>(null);
  const [bars, setBars] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selectedBar, setSelectedBar] = useState<any>(null);
  const [routeCoords, setRouteCoords] = useState<any[]>([]);
  const [routeInfo, setRouteInfo] = useState<any>(null);

  useEffect(() => {
    loadMapData();
  }, []);

  const loadMapData = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        setError("Permiso de ubicación denegado");
        setIsLoading(false);
        return;
      }

      const currentLocation = await Location.getCurrentPositionAsync({});
      setLocation(currentLocation);

      const response = await apiRequest("GET", `/api/public/businesses`);
      const data = await response.json();

      if (data.success || data.businesses || Array.isArray(data)) {
        const listadoBares = data.businesses || (Array.isArray(data) ? data : []);
        const activeBars = listadoBares.filter(
          (b: any) =>
            b.latitude !== null &&
            b.longitude !== null &&
            !Number.isNaN(parseFloat(b.latitude)) &&
            !Number.isNaN(parseFloat(b.longitude))
        );

        const barsEnriched = await Promise.all(
          activeBars.map(async (bar: any) => {
            try {
              const promoRes = await apiRequest("GET", `/api/promotions?businessId=${bar.id}`);
              const promoData = await promoRes.json();

              if (promoData.success && promoData.promotions) {
                const now = Date.now();
                const flashPromos = promoData.promotions.filter((p: any) => {
                  if (p.type !== "flash" || !p.isActive) return false;
                  const startOk = !p.startTime || new Date(p.startTime).getTime() <= now;
                  const endOk = !p.endTime || new Date(p.endTime).getTime() >= now;
                  return startOk && endOk;
                });

                return {
                  ...bar,
                  hasFlashPromo: flashPromos.length > 0,
                  flashPromoCount: flashPromos.length,
                };
              }
            } catch (err) {
              console.error(`Error al verificar promociones del bar ${bar.id}:`, err);
            }
            return {
              ...bar,
              hasFlashPromo: bar.hasFlashPromo || false,
              flashPromoCount: bar.flashPromoCount || 0,
            };
          })
        );

        setBars(barsEnriched);
      }
    } catch (err: any) {
      console.error("Error loading map:", err);
      setError(err.message || "Error al cargar el mapa");
    } finally {
      setIsLoading(false);
    }
  };

  const openNativeMaps = (bar: any) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const lat = parseFloat(bar.latitude);
    const lng = parseFloat(bar.longitude);
    const label = encodeURIComponent(bar.name);

    const url = Platform.select({
      ios: `maps:0,0?q=${label}@${lat},${lng}`,
      android: `geo:0,0?q=${lat},${lng}(${label})`,
    });

    const fallbackUrl = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

    if (url) {
      Linking.canOpenURL(url)
        .then((supported) => {
          if (supported) {
            Linking.openURL(url);
          } else {
            Linking.openURL(fallbackUrl);
          }
        })
        .catch(() => {
          Linking.openURL(fallbackUrl);
        });
    } else {
      Linking.openURL(fallbackUrl);
    }
  };

  const getStatusDotColor = (bar: any) => {
    const isOpen = isBarOpenNow(bar);
    if (isStandardCustomer && bar.hasFlashPromo && isOpen) return "#FFD700";
    if (isOpen) return "#4CAF50";
    return "#788396";
  };

  const handleMarkerPress = (bar: any) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelectedBar(bar);
    setRouteCoords([]);
    setRouteInfo(null);
    mapRef.current?.animateToRegion({
      latitude: parseFloat(bar.latitude),
      longitude: parseFloat(bar.longitude),
      latitudeDelta: 0.01,
      longitudeDelta: 0.01,
    });
  };

  if (isLoading) {
    return (
      <View style={[styles.container, { backgroundColor: theme.background }]}>
        <ActivityIndicator size="large" color={AstroBarColors.primary} />
        <ThemedText type="body" style={styles.loadingText}>
          Cargando mapa...
        </ThemedText>
      </View>
    );
  }

  return (
    <View style={styles.fullContainer}>
      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        style={styles.map}
        initialRegion={{
          latitude: location?.coords.latitude || -34.6037,
          longitude: location?.coords.longitude || -58.3816,
          latitudeDelta: 0.05,
          longitudeDelta: 0.05,
        }}
        showsUserLocation={false}
        showsMyLocationButton={false}
        userInterfaceStyle="dark"
        customMapStyle={[
          { elementType: "geometry", stylers: [{ color: "#242f3e" }] },
          { elementType: "labels.text.fill", stylers: [{ color: "#746855" }] },
          { elementType: "labels.text.stroke", stylers: [{ color: "#242f3e" }] },
          {
            featureType: "administrative.locality",
            elementType: "labels.text.fill",
            stylers: [{ color: "#d59563" }],
          },
          { featureType: "poi", elementType: "labels.text.fill", stylers: [{ color: "#d59563" }] },
          { featureType: "poi.park", elementType: "geometry", stylers: [{ color: "#263c3f" }] },
          {
            featureType: "poi.park",
            elementType: "labels.text.fill",
            stylers: [{ color: "#6b9a76" }],
          },
          { featureType: "road", elementType: "geometry", stylers: [{ color: "#38414e" }] },
          {
            featureType: "road",
            elementType: "geometry.stroke",
            stylers: [{ color: "#212a37" }],
          },
          {
            featureType: "road",
            elementType: "labels.text.fill",
            stylers: [{ color: "#9ca5b3" }],
          },
          {
            featureType: "road.highway",
            elementType: "geometry",
            stylers: [{ color: "#746855" }],
          },
          {
            featureType: "road.highway",
            elementType: "geometry.stroke",
            stylers: [{ color: "#1f2835" }],
          },
          {
            featureType: "road.highway",
            elementType: "labels.text.fill",
            stylers: [{ color: "#f3d19c" }],
          },
          { featureType: "transit", elementType: "geometry", stylers: [{ color: "#2f3948" }] },
          {
            featureType: "transit.station",
            elementType: "labels.text.fill",
            stylers: [{ color: "#d59563" }],
          },
          { featureType: "water", elementType: "geometry", stylers: [{ color: "#17263c" }] },
          {
            featureType: "water",
            elementType: "labels.text.fill",
            stylers: [{ color: "#515c6d" }],
          },
          {
            featureType: "water",
            elementType: "labels.text.stroke",
            stylers: [{ color: "#17263c" }],
          },
        ]}
      >
        {bars.map((bar) => (
          <TrackedMarker
            key={bar.id}
            bar={bar}
            showFlashBolt={isStandardCustomer}
            onPress={() => handleMarkerPress(bar)}
          />
        ))}

        {location && (
          <TrackedUserMarker
            coordinate={{
              latitude: location.coords.latitude,
              longitude: location.coords.longitude,
            }}
          />
        )}

        {location && routeCoords.length > 0 && (
          <Polyline
            coordinates={routeCoords}
            strokeColor={AstroBarColors.primary}
            strokeWidth={5}
            lineDashPattern={[0]}
          />
        )}
      </MapView>

      <View style={styles.floatingButtonsContainer}>
        {location && (
          <Pressable
            style={({ pressed }) => [
              styles.floatingButton,
              { backgroundColor: theme.card, opacity: pressed ? 0.7 : 1 },
            ]}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              mapRef.current?.animateToRegion({
                latitude: location.coords.latitude,
                longitude: location.coords.longitude,
                latitudeDelta: 0.05,
                longitudeDelta: 0.05,
              });
            }}
          >
            <Feather name="crosshair" size={22} color={theme.text} />
          </Pressable>
        )}
      </View>

      {selectedBar && (
        <View style={[styles.bottomSheet, { backgroundColor: theme.card }]}>
          <View style={styles.sheetHeader}>
            <View style={{ flex: 1 }}>
              <ThemedText type="h3">{selectedBar.name}</ThemedText>
              <View style={{ flexDirection: "row", alignItems: "center", marginTop: 4 }}>
                <Feather
                  name="map-pin"
                  size={12}
                  color={theme.textSecondary}
                  style={{ marginRight: 4 }}
                />
                <ThemedText type="small" style={{ color: theme.textSecondary }}>
                  {selectedBar.address || "Ubicación disponible"}
                </ThemedText>
              </View>
              <View style={styles.statusRow}>
                <View
                  style={[styles.statusDot, { backgroundColor: getStatusDotColor(selectedBar) }]}
                />
                <ThemedText
                  type="small"
                  style={{ color: getStatusDotColor(selectedBar), fontWeight: "600" }}
                >
                  {isStandardCustomer && selectedBar.hasFlashPromo && isBarOpenNow(selectedBar)
                    ? `⚡ ${selectedBar.flashPromoCount} Flash Activo`
                    : isBarOpenNow(selectedBar)
                    ? "Abierto"
                    : "Cerrado"}
                </ThemedText>
              </View>
            </View>
            <Pressable onPress={() => setSelectedBar(null)} style={styles.closeButton}>
              <Feather name="x" size={24} color={theme.text} />
            </Pressable>
          </View>

          <View style={styles.buttonRow}>
            <Pressable
              style={[styles.actionButton, { backgroundColor: AstroBarColors.primary }]}
              onPress={() => openNativeMaps(selectedBar)}
            >
              <Feather name="navigation" size={18} color="#FFF" />
              <ThemedText
                type="small"
                style={{ color: "#FFF", marginLeft: 8, fontWeight: "600" }}
              >
                Cómo llegar
              </ThemedText>
            </Pressable>
            <Pressable
              style={[
                styles.actionButton,
                { backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border },
              ]}
              onPress={() =>
                navigation.navigate("BusinessDetail", { businessId: selectedBar.id })
              }
            >
              <Feather name="info" size={18} color={theme.text} />
              <ThemedText type="small" style={{ marginLeft: 8, fontWeight: "600" }}>
                Ver detalles
              </ThemedText>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", alignItems: "center" },
  fullContainer: { flex: 1 },
  map: { width, height },
  loadingText: { marginTop: Spacing.md },
  errorTitle: { marginTop: Spacing.md, marginBottom: Spacing.xs },
  errorText: { textAlign: "center", paddingHorizontal: Spacing.xl },
  markerWrapper: {
    width: 42,
    height: 42,
    justifyContent: "center",
    alignItems: "center",
  },
  flashBoltBadge: {
    position: "absolute",
    top: -2,
    right: -2,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#FFD700",
    borderWidth: 1.5,
    borderColor: "#05080f",
    justifyContent: "center",
    alignItems: "center",
  },
  floatingButtonsContainer: {
    position: "absolute",
    right: Spacing.md,
    top: "15%",
    gap: Spacing.sm,
    alignItems: "center",
  },
  floatingButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#00f2fe",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 6,
  },
  bottomSheet: {
    position: "absolute",
    bottom: 90,
    left: Spacing.md,
    right: Spacing.md,
    borderRadius: BorderRadius.xl,
    padding: Spacing.xl,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 10,
    elevation: 10,
  },
  sheetHeader: { flexDirection: "row", alignItems: "flex-start", marginBottom: Spacing.md },
  closeButton: { padding: Spacing.xs },
  statusRow: { flexDirection: "row", alignItems: "center", marginTop: Spacing.sm, gap: Spacing.xs },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  routeInfo: { flexDirection: "row", gap: Spacing.lg, marginBottom: Spacing.md, paddingVertical: Spacing.sm },
  routeItem: { flexDirection: "row", alignItems: "center" },
  buttonRow: { flexDirection: "row", gap: Spacing.md },
  actionButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: Spacing.md,
    borderRadius: BorderRadius.lg,
  },
});