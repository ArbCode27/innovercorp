"use client";

import type { Client } from "../../_lib/types";
import { InstallationsPanel } from "./installations-panel";

interface InstallationsViewProps {
  clients?: Client[];
}

export const InstallationsView = ({ clients = [] }: InstallationsViewProps) => (
  <section className="crm-scrollbar min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
    <InstallationsPanel clients={clients} />
  </section>
);
