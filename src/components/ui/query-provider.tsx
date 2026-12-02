/**
 * @file query-provider.tsx
 * @description Client-side TanStack Query provider scoped to the admin Command Deck.
 *
 * @dependencies
 * - @tanstack/react-query: QueryClient, QueryClientProvider
 * - react: useState
 *
 * @usedBy
 * - src/components/admin/admin-shell.tsx
 *
 * @author Divyesh
 * @created 2026-12-02
 */

"use client";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: true,
            retry: 1,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
