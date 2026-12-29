"use client";

import { createContext, useContext } from "react";

export const SpatialModeContext = createContext(false);

export function useIsSpatial(): boolean {
  return useContext(SpatialModeContext);
}
