"use client";

import { AlertCircle } from "lucide-react";

export const UnknownClientBanner = () => (
  <div className="flex shrink-0 items-center gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2.5 dark:border-amber-500/30 dark:bg-amber-950/40">
    <AlertCircle
      className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
      aria-hidden="true"
    />
    <p className="min-w-0 flex-1 text-xs text-amber-900 dark:text-amber-100">
      Cliente sin ficha de abonado. Puedes responder por WhatsApp.
    </p>
  </div>
);
