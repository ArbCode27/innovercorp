"use client";

import type { CrmWisproCaso } from "@/lib/wispro-types";
import type { Client } from "../../_lib/types";
import { WisproIssuesPanel } from "./wispro-issues-panel";

interface TicketsViewProps {
  clients?: Client[];
  onOpenClientChat?: (caso: CrmWisproCaso) => void;
  onCasosChanged?: () => void;
}

export const TicketsView = ({
  clients = [],
  onOpenClientChat,
  onCasosChanged,
}: TicketsViewProps) => (
  <section className="crm-scrollbar min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
    <WisproIssuesPanel
      clients={clients}
      onOpenClientChat={onOpenClientChat}
      onCasosChanged={onCasosChanged}
    />
  </section>
);
