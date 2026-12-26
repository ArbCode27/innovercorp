"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CRM_SURFACES } from "../../_lib/crm-theme";

interface BulkActionsBarProps {
  selectedCount: number;
  noun: string;
  onClear: () => void;
  disabled?: boolean;
  children: ReactNode;
}

export const BulkActionsBar = ({
  selectedCount,
  noun,
  onClear,
  disabled = false,
  children,
}: BulkActionsBarProps) => {
  if (!selectedCount) return null;

  return (
    <div
      className={`flex flex-col gap-2 rounded-2xl border px-3 py-2 sm:flex-row sm:items-center sm:justify-between ${CRM_SURFACES.border} ${CRM_SURFACES.elevated}`}
      role="region"
      aria-label="Acciones masivas">
      <p className={`text-sm font-medium ${CRM_SURFACES.textPrimary}`}>
        {selectedCount} {noun}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={onClear}>
          Limpiar selección
        </Button>
      </div>
    </div>
  );
};
