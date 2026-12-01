import React, { createContext, useContext, useState, useEffect, useCallback } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { apiRequest, setActiveBusinessId, queryClient } from "@/lib/query-client";
import { useAuth } from "./AuthContext";

export interface Business {
  id: string;
  name: string;
  description?: string;
  type?: string;
  image?: string;
  address?: string;
  phone?: string;
  isActive?: boolean;
  isOpen?: boolean;
  isPaused?: boolean;
  categories?: string;
  rating?: number;
  totalRatings?: number;
  deliveryFee?: number;
  minOrder?: number;
  deliveryTime?: string;
}

interface BusinessStats {
  pendingOrders: number;
  todayOrders: number;
  todayRevenue: number;
}

interface BusinessContextType {
  businesses: Business[];
  selectedBusiness: Business | null;
  isLoading: boolean;
  selectBusiness: (business: Business | null) => Promise<void>;
  loadBusinesses: () => Promise<void>;
  createBusiness: (data: Partial<Business>) => Promise<Business>;
  updateBusiness: (id: string, data: Partial<Business>) => Promise<void>;
  deleteBusiness: (id: string) => Promise<void>;
  getBusinessStats: (businessId: string) => Promise<BusinessStats>;
}

const BusinessContext = createContext<BusinessContextType | undefined>(undefined);

const SELECTED_BUSINESS_KEY = "@AstroBar_selected_business";

function pickPreferredBusiness(list: Business[], savedId: string | null): Business | null {
  if (!list || list.length === 0) return null;

  const activeBars = list.filter((b) => b.isActive !== false);
  const pool = activeBars.length > 0 ? activeBars : list;
  const realBars = pool.filter((b) => (b.name || "").trim().toLowerCase() !== "mi bar");
  const candidates = realBars.length > 0 ? realBars : pool;

  if (savedId) {
    const matched = candidates.find((b) => String(b.id) === String(savedId));
    if (matched) return matched;
  }

  return candidates[0] || null;
}

export function BusinessProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [selectedBusiness, setSelectedBusiness] = useState<Business | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const applySelectedBusiness = useCallback(async (business: Business | null) => {
    setSelectedBusiness(business);
    setActiveBusinessId(business?.id || null);
    if (business) {
      await AsyncStorage.setItem(SELECTED_BUSINESS_KEY, business.id);
    } else {
      await AsyncStorage.removeItem(SELECTED_BUSINESS_KEY);
    }
  }, []);

  const loadBusinesses = useCallback(async () => {
    if (!user || user.role !== "business_owner") {
      setBusinesses([]);
      await applySelectedBusiness(null);
      return;
    }

    setIsLoading(true);
    try {
      const response = await apiRequest("GET", "/api/business/my-businesses");

      if (response.status === 404) {
        setBusinesses([]);
        await applySelectedBusiness(null);
        return;
      }

      const data = await response.json();

      if (data.success && Array.isArray(data.businesses) && data.businesses.length > 0) {
        const activeList = data.businesses.filter((b: Business) => b.isActive !== false);
        const visibleList = activeList.length > 0 ? activeList : data.businesses;
        setBusinesses(visibleList);

        const savedId = await AsyncStorage.getItem(SELECTED_BUSINESS_KEY);
        const chosen = pickPreferredBusiness(visibleList, savedId);

        await applySelectedBusiness(chosen);
      } else {
        setBusinesses([]);
        await applySelectedBusiness(null);
      }
    } catch (error) {
      console.log("Error loading businesses:", error);
      setBusinesses([]);
      await applySelectedBusiness(null);
    } finally {
      setIsLoading(false);
    }
  }, [user, applySelectedBusiness]);

  useEffect(() => {
    if (user?.role === "business_owner") {
      loadBusinesses();
    } else {
      setBusinesses([]);
      applySelectedBusiness(null);
    }
  }, [user?.id, user?.role, loadBusinesses, applySelectedBusiness]);

  const selectBusiness = async (business: Business | null) => {
    await applySelectedBusiness(business);
    queryClient.invalidateQueries();
  };

  const createBusiness = async (data: Partial<Business>): Promise<Business> => {
    const response = await apiRequest("POST", "/api/business/create", data);
    const result = await response.json();

    if (!result.success) {
      throw new Error(result.error || "Error al crear negocio");
    }

    await loadBusinesses();
    if (result.business) {
      await applySelectedBusiness(result.business);
    }
    return result.business;
  };

  const updateBusiness = async (id: string, data: Partial<Business>) => {
    const response = await apiRequest("PUT", `/api/business/${id}`, data);
    const result = await response.json();

    if (!result.success) {
      throw new Error(result.error || "Error al actualizar negocio");
    }

    await loadBusinesses();
  };

  const deleteBusiness = async (id: string) => {
    const response = await apiRequest("DELETE", `/api/business/${id}`);
    const result = await response.json();

    if (!result.success) {
      throw new Error(result.error || "Error al eliminar negocio");
    }

    const remaining = businesses.filter((b) => b.id !== id);
    if (selectedBusiness?.id === id) {
      const savedId = await AsyncStorage.getItem(SELECTED_BUSINESS_KEY);
      await applySelectedBusiness(pickPreferredBusiness(remaining, savedId));
    }

    await loadBusinesses();
  };

  const getBusinessStats = async (businessId: string): Promise<BusinessStats> => {
    const response = await apiRequest("GET", `/api/business/${businessId}/stats`);
    const data = await response.json();

    return {
      pendingOrders: data.pendingOrders || 0,
      todayOrders: data.todayOrders || 0,
      todayRevenue: data.todayRevenue || 0,
    };
  };

  return (
    <BusinessContext.Provider
      value={{
        businesses,
        selectedBusiness,
        isLoading,
        selectBusiness,
        loadBusinesses,
        createBusiness,
        updateBusiness,
        deleteBusiness,
        getBusinessStats,
      }}
    >
      {children}
    </BusinessContext.Provider>
  );
}

export function useBusiness() {
  const context = useContext(BusinessContext);
  if (!context) {
    throw new Error("useBusiness must be used within a BusinessProvider");
  }
  return context;
}