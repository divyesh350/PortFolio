"use client";

import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";

import { PERSONAL_INFO } from "@/config/personal-info";
import type { PersonalInfo } from "@/types/personal-info";

const PersonalInfoContext = createContext<PersonalInfo | null>(null);

interface PersonalInfoProviderProps {
  children: ReactNode;
}

export function PersonalInfoProvider({ children }: PersonalInfoProviderProps) {
  const value = useMemo(() => PERSONAL_INFO, []);

  return (
    <PersonalInfoContext.Provider value={value}>
      {children}
    </PersonalInfoContext.Provider>
  );
}

export function usePersonalInfo(): PersonalInfo {
  const context = useContext(PersonalInfoContext);

  if (!context) {
    throw new Error("usePersonalInfo must be used within PersonalInfoProvider");
  }

  return context;
}