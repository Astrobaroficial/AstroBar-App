import { QueryClient } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";

const DEFAULT_BACKEND_URL = "https://astrobar-app-production-4821.up.railway.app";
const TOKEN_KEYS = ["@astrobar_token", "token", "authToken"];

let cachedAuthToken: string | null = null;

export function getApiUrl(): string {
  const envUrl =
    process.env.EXPO_PUBLIC_BACKEND_URL ||
    process.env.EXPO_PUBLIC_API_URL ||
    DEFAULT_BACKEND_URL;

  return String(envUrl).trim().replace(/\/+$/, "");
}

export async function setTokenCache(token: string | null): Promise<void> {
  cachedAuthToken = token && token.trim().length > 0 ? token.trim() : null;

  try {
    if (cachedAuthToken) {
      await AsyncStorage.setItem("@astrobar_token", cachedAuthToken);
    } else {
      await Promise.all(TOKEN_KEYS.map((k) => AsyncStorage.removeItem(k)));
    }
  } catch {
    // Ignorar errores de storage
  }
}

export async function clearTokenCache(): Promise<void> {
  cachedAuthToken = null;
  try {
    await Promise.all(TOKEN_KEYS.map((k) => AsyncStorage.removeItem(k)));
  } catch {
    // Ignorar errores de storage
  }
}

async function resolveAuthToken(): Promise<string | null> {
  if (cachedAuthToken) return cachedAuthToken;

  try {
    for (const key of TOKEN_KEYS) {
      const value = await AsyncStorage.getItem(key);
      if (value && value.trim().length > 0) {
        cachedAuthToken = value.trim();
        return cachedAuthToken;
      }
    }
  } catch {
    // Ignorar errores de lectura de storage
  }

  return null;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await resolveAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function apiRequest(
  method: string,
  route: string,
  data?: unknown
): Promise<Response> {
  const baseUrl = getApiUrl();
  const cleanRoute = route.startsWith("/") ? route : `/${route}`;
  const url = cleanRoute.startsWith("http") ? cleanRoute : `${baseUrl}${cleanRoute}`;

  const authHeaders = await getAuthHeaders();
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...authHeaders,
  };

  const options: RequestInit = {
    method: method.toUpperCase(),
    headers,
  };

  if (data !== undefined && method.toUpperCase() !== "GET" && method.toUpperCase() !== "HEAD") {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }

  return await fetch(url, options);
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: async ({ queryKey }) => {
        const key0 = String(queryKey[0] || "");
        const url = key0.startsWith("http")
          ? key0
          : `${getApiUrl()}${key0.startsWith("/") ? key0 : `/${key0}`}`;

        const authHeaders = await getAuthHeaders();
        const res = await fetch(url, {
          headers: {
            Accept: "application/json",
            ...authHeaders,
          },
        });

        const rawText = await res.text().catch(() => "");
        let parsedData: any = {};
        if (rawText) {
          try {
            parsedData = JSON.parse(rawText);
          } catch {
            parsedData = { message: rawText };
          }
        }

        if (!res.ok) {
          throw new Error(parsedData?.error || parsedData?.message || `Error HTTP ${res.status}`);
        }

        return parsedData;
      },
      retry: 1,
      staleTime: 1000 * 30,
    },
  },
});