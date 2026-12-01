import React, { useState, useEffect } from "react";
import {
  View,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  Platform,
  TextInput,
  Alert,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import * as Haptics from "expo-haptics";
import { CameraView, Camera } from "expo-camera";

import { ThemedText } from "@/components/ThemedText";
import { Button } from "@/components/Button";
import { useTheme } from "@/hooks/useTheme";
import { useBusiness } from "@/contexts/BusinessContext";
import { Spacing, BorderRadius, AstroBarColors } from "@/constants/theme";
import { apiRequest } from "@/lib/query-client";

async function parseApiResponse(res: any): Promise<any> {
  if (!res) return {};
  if (typeof res.json === "function") {
    return await res.json();
  }
  if (res.data !== undefined) {
    return res.data;
  }
  return res;
}

export default function ScanQRScreen() {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const { selectedBusiness } = useBusiness();
  const navigation = useNavigation<any>();

  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const [scanned, setScanned] = useState(false);
  const [manualCode, setManualCode] = useState("");
  const [isProcessing, setIsProcessing] = useState(false);
  const [showManual, setShowManual] = useState(false);

  useEffect(() => {
    requestCameraPermission();
  }, []);

  const requestCameraPermission = async () => {
    try {
      const permissionFn =
        typeof Camera?.requestCameraPermissionsAsync === "function"
          ? Camera.requestCameraPermissionsAsync
          : typeof Camera?.requestPermissionsAsync === "function"
          ? Camera.requestPermissionsAsync
          : null;

      if (!permissionFn) {
        setHasPermission(false);
        return;
      }

      const { status } = await permissionFn();
      setHasPermission(status === "granted");
    } catch {
      setHasPermission(false);
    }
  };

  const triggerHaptic = (type: "success" | "error") => {
    const fn =
      type === "success"
        ? Haptics?.notificationAsync
        : Haptics?.notificationAsync;
    const style =
      type === "success"
        ? Haptics?.NotificationFeedbackType?.Success
        : Haptics?.NotificationFeedbackType?.Error;

    if (typeof fn === "function" && style) {
      fn(style).catch(() => {});
    }
  };

  const handleBarCodeScanned = ({ data }: { data: string }) => {
    if (scanned || isProcessing || !data) return;
    setScanned(true);
    triggerHaptic("success");
    redeemPromotion(data);
  };

  const redeemPromotion = async (rawCode: string) => {
    const cleanCode = String(rawCode || "").trim();
    if (!cleanCode) {
      Alert.alert("Código vacío", "Ingresá o escaneá un código QR válido.");
      setScanned(false);
      return;
    }

    setIsProcessing(true);

    try {
      const payload: Record<string, any> = {
        qrCode: cleanCode,
      };
      if (selectedBusiness?.id) {
        payload.businessId = selectedBusiness.id;
      }

      const response = await apiRequest("POST", "/api/promotions/redeem", payload);
      const data = await parseApiResponse(response);

      if (data && data.success) {
        triggerHaptic("success");
        setManualCode("");
        Alert.alert(
          "Promoción canjeada",
          data.message || "Promoción canjeada exitosamente. El cliente ganó 10 puntos.",
          [
            {
              text: "Aceptar",
              onPress: () => setScanned(false),
            },
          ]
        );
      } else {
        triggerHaptic("error");
        Alert.alert(
          "No se pudo canjear",
          data?.error || data?.message || "Código QR inválido o ya canjeado.",
          [
            {
              text: "Reintentar",
              onPress: () => setScanned(false),
            },
          ]
        );
      }
    } catch (error: any) {
      triggerHaptic("error");
      Alert.alert(
        "Error al validar QR",
        error?.message || "No se pudo validar el código QR.",
        [
          {
            text: "Reintentar",
            onPress: () => setScanned(false),
          },
        ]
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleManualSubmit = () => {
    if (!manualCode.trim()) {
      Alert.alert("Código requerido", "Ingresá un código QR.");
      return;
    }
    redeemPromotion(manualCode);
  };

  if (hasPermission === null) {
    return (
      <View style={[styles.container, { backgroundColor: theme.background }]}>
        <ActivityIndicator size="large" color={AstroBarColors.primary} />
        <ThemedText type="body" style={{ marginTop: Spacing.md }}>
          Solicitando permisos de cámara...
        </ThemedText>
      </View>
    );
  }

  if (hasPermission === false) {
    return (
      <View style={[styles.container, { backgroundColor: theme.background }]}>
        <Feather name="camera-off" size={64} color={theme.textSecondary} />
        <ThemedText type="h3" style={{ marginTop: Spacing.lg }}>
          Sin acceso a cámara
        </ThemedText>
        <ThemedText
          type="body"
          style={{ marginTop: Spacing.sm, textAlign: "center", paddingHorizontal: Spacing.xl }}
        >
          Necesitamos acceso a la cámara para escanear códigos QR
        </ThemedText>
        <Button onPress={requestCameraPermission} style={{ marginTop: Spacing.xl }}>
          Solicitar Permiso
        </Button>
      </View>
    );
  }

  return (
    <View style={styles.fullContainer}>
      <LinearGradient
        colors={["rgba(0,0,0,0.8)", "transparent", "rgba(0,0,0,0.8)"]}
        style={styles.overlay}
      >
        <View style={[styles.header, { paddingTop: insets.top + Spacing.md }]}>
          <Pressable onPress={() => navigation.goBack()} style={styles.backButton}>
            <Feather name="x" size={24} color="#FFFFFF" />
          </Pressable>
          <ThemedText type="h3" style={{ color: "#FFFFFF" }}>
            Escanear QR
          </ThemedText>
          <Pressable onPress={() => setShowManual(!showManual)} style={styles.backButton}>
            <Feather name="edit-3" size={20} color="#FFFFFF" />
          </Pressable>
        </View>

        {!showManual && Platform.OS !== "web" && (
          <CameraView
            style={styles.camera}
            facing="back"
            onBarcodeScanned={scanned ? undefined : handleBarCodeScanned}
            barcodeScannerSettings={{
              barcodeTypes: ["qr"],
            }}
          />
        )}

        <View style={styles.content}>
          <View style={styles.scanFrame}>
            <View style={[styles.corner, styles.cornerTopLeft]} />
            <View style={[styles.corner, styles.cornerTopRight]} />
            <View style={[styles.corner, styles.cornerBottomLeft]} />
            <View style={[styles.corner, styles.cornerBottomRight]} />
          </View>

          <ThemedText type="body" style={styles.instruction}>
            {isProcessing ? "Procesando..." : "Apuntá la cámara al código QR del cliente"}
          </ThemedText>

          {showManual && (
            <View style={[styles.manualCard, { backgroundColor: theme.card }]}>
              <ThemedText type="body" style={{ marginBottom: Spacing.md }}>
                Ingresar código manualmente:
              </ThemedText>
              <TextInput
                style={[styles.input, { backgroundColor: theme.background, color: theme.text }]}
                placeholder="ASTRO-XXXXXXXX"
                placeholderTextColor={theme.textSecondary}
                value={manualCode}
                onChangeText={setManualCode}
                autoCapitalize="characters"
                autoCorrect={false}
              />
              <Button
                onPress={handleManualSubmit}
                disabled={isProcessing}
                style={{ marginTop: Spacing.md }}
              >
                {isProcessing ? <ActivityIndicator color="#FFFFFF" /> : "CANJEAR"}
              </Button>
            </View>
          )}

          {isProcessing && (
            <View style={styles.processingOverlay}>
              <ActivityIndicator size="large" color="#FFFFFF" />
              <ThemedText type="body" style={{ color: "#FFFFFF", marginTop: Spacing.md }}>
                Validando...
              </ThemedText>
            </View>
          )}
        </View>
      </LinearGradient>
    </View>
  );
}

const styles = StyleSheet.create({
  fullContainer: {
    flex: 1,
    backgroundColor: "#000000",
  },
  container: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  camera: {
    ...StyleSheet.absoluteFillObject,
  },
  overlay: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.md,
    zIndex: 10,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  content: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: Spacing.xl,
  },
  scanFrame: {
    width: 250,
    height: 250,
    position: "relative",
  },
  corner: {
    position: "absolute",
    width: 40,
    height: 40,
    borderColor: "#FFD700",
    borderWidth: 4,
  },
  cornerTopLeft: {
    top: 0,
    left: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
  },
  cornerTopRight: {
    top: 0,
    right: 0,
    borderLeftWidth: 0,
    borderBottomWidth: 0,
  },
  cornerBottomLeft: {
    bottom: 0,
    left: 0,
    borderRightWidth: 0,
    borderTopWidth: 0,
  },
  cornerBottomRight: {
    bottom: 0,
    right: 0,
    borderLeftWidth: 0,
    borderTopWidth: 0,
  },
  instruction: {
    color: "#FFFFFF",
    textAlign: "center",
    marginTop: Spacing.xl,
    textShadowColor: "rgba(0,0,0,0.8)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  manualCard: {
    width: "100%",
    borderRadius: BorderRadius.xl,
    padding: Spacing.xl,
    marginTop: Spacing.xl,
  },
  input: {
    height: 52,
    borderRadius: BorderRadius.lg,
    paddingHorizontal: Spacing.lg,
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: 2,
  },
  processingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.8)",
    justifyContent: "center",
    alignItems: "center",
  },
});