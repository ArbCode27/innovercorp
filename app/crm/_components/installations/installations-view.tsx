"use client";

import { InstallationsPanel } from "./installations-panel";

export const InstallationsView = () => (
  <section className="crm-scrollbar min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
    <InstallationsPanel />
  </section>
);
