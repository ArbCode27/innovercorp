import type { CrmInstallationOrder } from "@/lib/crm-installation-orders";
import type { WisproEmployee } from "@/lib/wispro-types";
import type {
  CreateInstallationInput,
  EditInstallationInput,
  ManageInstallationInput,
} from "./installation-schema";

const parseError = async (response: Response, fallback: string) => {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return payload?.error || `${fallback} (HTTP ${response.status})`;
};

export const installationClient = {
  async loadEmployees() {
    const response = await fetch("/api/crm/wispro/catalog", {
      cache: "no-store",
    });
    const payload = (await response.json()) as {
      employees?: WisproEmployee[];
      error?: string;
    };
    if (!response.ok) {
      throw new Error(payload.error || "No se cargaron los técnicos");
    }
    return payload.employees || [];
  },

  async listOrders() {
    const response = await fetch("/api/instalaciones", { cache: "no-store" });
    const payload = (await response.json()) as {
      orders?: CrmInstallationOrder[];
      error?: string;
    };
    if (!response.ok) {
      throw new Error(
        payload.error || "No se cargaron las órdenes de instalación",
      );
    }
    return payload.orders || [];
  },

  async getOrder(id: string) {
    const response = await fetch(
      `/api/instalaciones?id=${encodeURIComponent(id)}`,
      { cache: "no-store" },
    );
    const payload = (await response.json()) as {
      order?: CrmInstallationOrder;
      error?: string;
    };
    if (!response.ok || !payload.order) {
      throw new Error(payload.error || "No se cargó el detalle de la orden");
    }
    return payload.order;
  },

  async createOrder(input: CreateInstallationInput) {
    const response = await fetch("/api/instalaciones", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const payload = (await response.json()) as {
      order?: CrmInstallationOrder;
      error?: string;
    };
    if (!response.ok || !payload.order) {
      throw new Error(
        payload.error ||
          (await parseError(response, "No se creó la orden de instalación")),
      );
    }
    return payload.order;
  },

  async manageOrder(input: ManageInstallationInput) {
    const response = await fetch("/api/instalaciones", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const payload = (await response.json()) as {
      ok?: boolean;
      action?: string;
      order?: CrmInstallationOrder;
      id?: string;
      error?: string;
    };
    if (!response.ok) {
      throw new Error(
        payload.error ||
          (await parseError(response, "No se actualizó la orden")),
      );
    }
    return payload;
  },

  async editOrder(input: EditInstallationInput) {
    return this.manageOrder({
      action: "edit",
      ...input,
    });
  },

  async deleteOrder(id: string) {
    return this.manageOrder({
      action: "delete",
      id,
    });
  },

  async bulkDeleteOrders(ids: string[]) {
    const results = await Promise.allSettled(
      ids.map((id) => this.deleteOrder(id)),
    );
    const succeeded = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.filter((r) => r.status === "rejected").length;
    return { succeeded, failed };
  },

  async bulkReassignOrders(ids: string[], employeeId: string) {
    const results = await Promise.allSettled(
      ids.map((id) =>
        this.manageOrder({
          action: "reassign",
          id,
          employeeId,
        }),
      ),
    );
    const succeeded = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.filter((r) => r.status === "rejected").length;
    return { succeeded, failed };
  },

  async uploadFacade(file: File) {
    const body = new FormData();
    body.append("image", file);
    const response = await fetch("/api/crm/media/installation", {
      method: "POST",
      body,
    });
    const payload = (await response.json()) as { url?: string; error?: string };
    if (!response.ok || !payload.url) {
      throw new Error(payload.error || "No se subió la foto de fachada");
    }
    return payload.url;
  },
};
