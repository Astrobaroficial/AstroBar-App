import { QueryClient } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";

const DEFAULT_BACKEND_URL = "https://astrobar-app-production-4821.up.railway.app";

export function getApiUrl(): string {
  const envUrl =
    process.env.EXPO_PUBLIC_BACKEND_URL ||
    process.env.EXPO_PUBLIC_API_URL ||
    DEFAULT_BACKEND_URL;

  return String(envUrl).trim().replace(/\/+$/, "");
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  try {
    const token =
      (await AsyncStorage.getItem("@astrobar_token")) ||
      (await AsyncStorage.getItem("token")) ||
      (await AsyncStorage.getItem("authToken"));

    if (token) {
      return { Authorization: `Bearer ${token}` };
    }
  } catch {
    // Ignorar errores de lectura de storage
  }
  return {};
}

export async function apiRequest(
  method: string,
  route: string,
  data?: unknown
): Promise<any> {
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

  const response = await fetch(url, options);

  const rawText = await response.text().catch(() => "");
  let parsedData: any = {};

  if (rawText) {
    try {
      parsedData = JSON.parse(rawText);
    } catch {
      parsedData = { message: rawText };
    }
  }

  if (!response.ok) {
    const errorMessage =
      parsedData?.error ||
      parsedData?.message ||
      `Error HTTP ${response.status}`;
    const err: any = new Error(errorMessage);
    err.status = response.status;
    err.data = parsedData;
    throw err;
  }

  return parsedData;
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