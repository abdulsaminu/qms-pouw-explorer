"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isQmsDataError } from "@qms-pouw/qms-data";
import { useState, type ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { LiveEngine } from "@/components/live/LiveEngine";

export function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // qms-data already retries 429 and transient failures within its budget.
            retry: (n, e) => n < 1 && !(isQmsDataError(e) && (e.kind === "not_found" || e.kind === "schema" || e.kind === "rate_limited")),
            refetchOnWindowFocus: false,
            refetchIntervalInBackground: false,
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <LiveEngine />
        {children}
      </TooltipProvider>
    </QueryClientProvider>
  );
}
