import { QueryClient, QueryFunction } from "@tanstack/react-query";
import { API_CONFIG } from "@/constants/api";

/**
 * Gets the base URL for the Express API server
 * @returns {string} The API base URL
 */
export function getApiUrl(): string {
  return API_CONFIG.BASE_URL;
}

// Token cache to avoid repeated AsyncStorage reads
let tokenCache: string | null = null;
let tokenCacheTime = 0;
const TOKEN_CACHE_DURATION = 5000; // 5 seconds
const REQUEST_TIMEOUT_MS = 12000; // 12 seconds

let activeBusinessIdCache: string | null = null;

export function setActiveBusinessId(businessId: string | null) {
  activeBusinessIdCache = businessId;
}

async function getActiveBusinessId(): Promise<string | null> {
  if (activeBusinessIdCache) return activeBusinessIdCache;
  try {
    const AsyncStorage = require("@react-native-async-storage/async-storage").default;
    const saved = await AsyncStorage.getItem("@AstroBar_selected_business");
    if (saved) {
      activeBusinessIdCache = saved;
    }
    return saved;
  } catch {
    return null;
  }
}

async function getAuthToken(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && tokenCache && Date.now() - tokenCacheTime < TOKEN_CACHE_DURATION) {
    return tokenCache;
  }

  try {
    const AsyncStorage = require("@react-native-async-storage/async-storage").default;

    let token: string | null = await AsyncStorage.getItem("token");

    if (!token) {
      const stored = await AsyncStorage.getItem("@AstroBar_user");
      if (stored) {
        const parsed = JSON.parse(stored);
        token = parsed?.token || null;
      }
    }

    if (token) {
      tokenCache = token;
      tokenCacheTime = Date.now();
    } else {
      tokenCache = null;
      tokenCacheTime = 0;
    }

    return token;
  } catch {
    return null;
  }
}

// Clear token cache (call on logout)
export function clearTokenCache() {
  tokenCache = null;
  tokenCacheTime = 0;
}

function normalizeRoute(route: unknown): string {
  if (typeof route !== "string" || !route.trim()) {
    throw new Error("Ruta inválida enviada a la API");
  }
  return route.trim().replace(/^\//, "");
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

function isRetryableStatus(status: number): boolean {
  // Nunca reintentar 429 ni errores 4xx
  return status === 502 || status === 503 || status === 504;
}

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    if (res.status === 401) {
      clearTokenCache();
    }
    const text = (await res.text()) || res.statusText;
    if (res.status === 429) {
      throw new Error("429: Demasiadas solicitudes al servidor. Esperá unos segundos.");
    }
    throw new Error(`${res.status}: ${text}`);
  }
}

async function buildHeaders(includeJsonBody: boolean): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (includeJsonBody) {
    headers["Content-Type"] = "application/json";
  }

  const token = await getAuthToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const activeBusinessId = await getActiveBusinessId();
  if (activeBusinessId) {
    headers["x-business-id"] = activeBusinessId;
  }

  return headers;
}

export async function apiRequest(
  method: string,
  route: string,
  data?: unknown | undefined,
): Promise<Response> {
  const baseUrl = getApiUrl().replace(/\/$/, "");
  const cleanRoute = normalizeRoute(route);
  const url = `${baseUrl}/${cleanRoute}`;

  const headers = await buildHeaders(data !== undefined);

  const init: RequestInit = {
    method,
    headers,
    body: data !== undefined ? JSON.stringify(data) : undefined,
    credentials: "include",
  };

  let res: Response;
  try {
    res = await fetchWithTimeout(url, init);
    if (isRetryableStatus(res.status)) {
      await new Promise((r) => setTimeout(r, 500));
      const refreshedToken = await getAuthToken(true);
      if (refreshedToken) {
        headers["Authorization"] = `Bearer ${refreshedToken}`;
      }
      res = await fetchWithTimeout(url, { ...init, headers });
    }
  } catch (err: any) {
    // Reintenta una vez solo ante error de red o timeout (nunca ante 429)
    if (String(err?.message || "").startsWith("429")) {
      throw err;
    }
    await new Promise((r) => setTimeout(r, 500));
    const refreshedToken = await getAuthToken(true);
    if (refreshedToken) {
      headers["Authorization"] = `Bearer ${refreshedToken}`;
    }
    res = await fetchWithTimeout(url, { ...init, headers });
  }

  await throwIfResNotOk(res);
  return res;
}

// Use when you need to handle non-2xx responses manually
export async function apiRequestRaw(
  method: string,
  route: string,
  data?: unknown | undefined,
): Promise<Response> {
  const baseUrl = getApiUrl().replace(/\/$/, "");
  const cleanRoute = normalizeRoute(route);
  const url = `${baseUrl}/${cleanRoute}`;

  const headers = await buildHeaders(data !== undefined);

  return fetchWithTimeout(url, {
    method,
    headers,
    body: data !== undefined ? JSON.stringify(data) : undefined,
    credentials: "include",
  });
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const baseUrl = getApiUrl().replace(/\/$/, "");
    const cleanRoute = queryKey.join("/").replace(/^\//, "");
    const url = `${baseUrl}/${cleanRoute}`;

    const headers = await buildHeaders(false);

    const res = await fetchWithTimeout(url, {
      headers,
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      clearTokenCache();
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: 5 * 60 * 1000, // 5 minutos
      gcTime: 10 * 60 * 1000, // 10 minutos
      retry: (failureCount, error: any) => {
        if (String(error?.message || "").startsWith("429")) return false;
        return failureCount < 1;
      },
    },
    mutations: {
      retry: false,
    },
  },
});