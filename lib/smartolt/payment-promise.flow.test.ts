import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmPayment } from "@/app/api/crm/_lib/crm-payments";

const enqueueOnuAction = vi.fn();
const listClientOnus = vi.fn();
const loadSaeCredentials = vi.fn();
const getSaeAbonadoSaldo = vi.fn();
const refreshClientBillingFromSae = vi.fn();

vi.mock("./tasks", () => ({
  enqueueOnuAction: (...args: unknown[]) => enqueueOnuAction(...args),
  applyTaskStatusToPromise: vi.fn(),
  syncTaskFromSmartOlt: vi.fn(),
}));

vi.mock("./onus", () => ({
  listClientOnus: (...args: unknown[]) => listClientOnus(...args),
  updateClientOnuAdministrativeStatus: vi.fn(),
}));

vi.mock("./store", () => ({
  loadSmartOltCredentials: vi.fn(async () => ({ credentials: null })),
}));

vi.mock("./http", () => ({
  getOnuDetails: vi.fn(),
}));

vi.mock("@/lib/sae/store", () => ({
  loadSaeCredentials: (...args: unknown[]) => loadSaeCredentials(...args),
  resolveRootOrganizationId: vi.fn(async () => "org-1"),
}));

vi.mock("@/lib/sae/http", () => ({
  getSaeAbonadoSaldo: (...args: unknown[]) => getSaeAbonadoSaldo(...args),
}));

vi.mock("@/lib/sae/billing-snapshot", () => ({
  refreshClientBillingFromSae: (...args: unknown[]) => refreshClientBillingFromSae(...args),
}));

vi.mock("@/lib/sae/identify", () => ({
  identifySaeClientByCedula: vi.fn(),
}));

type Row = Record<string, unknown>;

const createMemoryClient = (seed: {
  payments?: Row[];
  clients?: Row[];
  promises?: Row[];
}) => {
  const tables: Record<string, Row[]> = {
    crm_payments: [...(seed.payments || [])],
    clients: [...(seed.clients || [])],
    payment_promises: [...(seed.promises || [])],
    organization_integrations: [{ organization_id: "org-1", provider: "sae", status: "connected" }],
    agents: [{ id: 1, organization_id: "org-1" }],
  };

  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let pendingUpdate: Row | null = null;
    let pendingDelete = false;
    let pendingInsert: Row | null = null;
    let limitCount: number | null = null;
    let countOnly = false;

    const apply = () => {
      let rows = (tables[table] || []).filter((row) => filters.every((filter) => filter(row)));
      if (limitCount != null) rows = rows.slice(0, limitCount);
      return rows;
    };

    const finishMutation = () => {
      if (pendingInsert) {
        const row = { id: pendingInsert.id || `promise-${tables.payment_promises.length + 1}`, ...pendingInsert };
        tables[table] = [...(tables[table] || []), row];
        pendingInsert = null;
        return { data: row, error: null };
      }
      const rows = apply();
      if (pendingUpdate) {
        for (const row of rows) Object.assign(row, pendingUpdate);
        pendingUpdate = null;
        return { data: rows[0] || null, error: null };
      }
      if (pendingDelete) {
        const ids = new Set(rows.map((row) => row.id));
        tables[table] = (tables[table] || []).filter((row) => !ids.has(row.id));
        pendingDelete = false;
        return { data: null, error: null };
      }
      return { data: rows, error: null };
    };

    const query = {
      select: (_columns?: string, options?: { count?: string; head?: boolean }) => {
        countOnly = Boolean(options?.head);
        return query;
      },
      insert: (row: Row) => {
        pendingInsert = row;
        return query;
      },
      update: (row: Row) => {
        pendingUpdate = row;
        return query;
      },
      delete: () => {
        pendingDelete = true;
        return query;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return query;
      },
      neq: (column: string, value: unknown) => {
        filters.push((row) => row[column] !== value);
        return query;
      },
      in: (column: string, values: unknown[]) => {
        filters.push((row) => values.includes(row[column]));
        return query;
      },
      lte: (column: string, value: string) => {
        filters.push((row) => String(row[column] || "") <= value);
        return query;
      },
      gt: (column: string, value: string) => {
        filters.push((row) => String(row[column] || "") > value);
        return query;
      },
      limit: (value: number) => {
        limitCount = value;
        return query;
      },
      order: () => query,
      maybeSingle: async () => {
        const result = finishMutation();
        if (countOnly) return { data: null, error: null, count: apply().length };
        const data = Array.isArray(result.data) ? result.data[0] || null : result.data;
        return { data, error: null };
      },
      then: undefined as unknown,
    };

    const run = async () => {
      if (pendingInsert || pendingUpdate || pendingDelete) return finishMutation();
      const rows = apply();
      if (countOnly) return { data: null, error: null, count: rows.length };
      return { data: rows, error: null };
    };

    return Object.assign(query, {
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        run().then(resolve, reject),
    });
  };

  return {
    from,
    tables,
  };
};

const payment = (overrides: Partial<CrmPayment> = {}): CrmPayment =>
  ({
    id: "pay-1",
    client_id: 12,
    conversation_id: 4,
    message_id: 8,
    submitted_by_agent_id: 1,
    wispro_client_id: null,
    client_name: "Ana Pérez",
    cedula: "12345678",
    phone_id: "58412",
    amount: 30,
    amount_raw: "30",
    bank: "Bancamiga",
    transaction_code: "998877",
    payment_date: "2026-12-21",
    comment: null,
    status: "EN_PROCESO",
    source: "advisor",
    external_payment_id: null,
    external_api_status: null,
    external_response: null,
    error_message: null,
    receipt_media_url: null,
    receipt_metadata: { sae_abonado_id: "A-1", amount_usd: 30 },
    created_at: "2026-12-21T12:00:00.000Z",
    updated_at: "2026-12-21T12:00:00.000Z",
    ...overrides,
  }) as CrmPayment;

describe("flujo de promesas SAE + SmartOLT", () => {
  beforeEach(() => {
    enqueueOnuAction.mockReset();
    listClientOnus.mockReset();
    loadSaeCredentials.mockReset();
    getSaeAbonadoSaldo.mockReset();
    refreshClientBillingFromSae.mockReset();

    loadSaeCredentials.mockResolvedValue({
      credentials: { apiToken: "t", apiConnect: "c", baseUrl: "https://sae" },
      row: { status: "connected" },
    });
    getSaeAbonadoSaldo.mockResolvedValue({ suscripcion: 25 });
    refreshClientBillingFromSae.mockResolvedValue({ pendingInvoice: { monto: 25 } });
    listClientOnus.mockResolvedValue([{ onu_external_id: "ONU1" }]);
    enqueueOnuAction.mockResolvedValue({
      ok: true,
      taskId: "task-1",
      reason: null,
      results: [{ status: "succeeded" }],
    });
  });

  it("pago completo en CRM crea promesa", async () => {
    const { grantPromiseForRegisteredPayment } = await import("./payment-promise");
    const supabase = createMemoryClient({
      payments: [payment()],
      clients: [
        {
          id: 12,
          organization_id: "org-1",
          sae_abonado_id: "A-1",
          wispro_id: null,
          cedula: "12345678",
        },
      ],
    });

    const notice = await grantPromiseForRegisteredPayment(supabase as never, payment());
    expect(notice?.outcome).toBe("granted");
    expect(supabase.tables.payment_promises).toHaveLength(1);
    expect(enqueueOnuAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "enable" }),
    );
  });

  it("RECIBIDO incompleto no crea promesa", async () => {
    const { grantPromiseForRegisteredPayment } = await import("./payment-promise");
    const supabase = createMemoryClient({
      clients: [{ id: 12, organization_id: "org-1", sae_abonado_id: "A-1" }],
    });
    const notice = await grantPromiseForRegisteredPayment(
      supabase as never,
      payment({ status: "RECIBIDO", bank: null, transaction_code: null }),
    );
    expect(notice).toBeNull();
    expect(supabase.tables.payment_promises).toHaveLength(0);
  });

  it("pago Wispro no crea promesa SmartOLT", async () => {
    const { grantPromiseForRegisteredPayment } = await import("./payment-promise");
    const supabase = createMemoryClient({
      clients: [
        {
          id: 12,
          organization_id: "org-1",
          sae_abonado_id: null,
          wispro_id: "w-1",
          cedula: "12345678",
        },
      ],
    });
    const notice = await grantPromiseForRegisteredPayment(
      supabase as never,
      payment({
        wispro_client_id: "w-1",
        receipt_metadata: { amount_usd: 30 },
      }),
    );
    expect(notice).toBeNull();
    expect(supabase.tables.payment_promises).toHaveLength(0);
  });

  it("la conciliación no crea promesa", async () => {
    const { grantPromiseForRegisteredPayment } = await import("./payment-promise");
    const supabase = createMemoryClient({
      clients: [{ id: 12, organization_id: "org-1", sae_abonado_id: "A-1" }],
    });
    const notice = await grantPromiseForRegisteredPayment(
      supabase as never,
      payment({ status: "APROBADO" }),
    );
    expect(notice).toBeNull();
    expect(supabase.tables.payment_promises).toHaveLength(0);
  });

  it("la conciliación borra la promesa y deja la ONU habilitada", async () => {
    const { settlePromiseForPayment } = await import("./payment-promise");
    const supabase = createMemoryClient({
      promises: [
        {
          id: "prom-1",
          organization_id: "org-1",
          client_id: 12,
          payment_id: "pay-1",
          status: "active",
          onu_external_ids: ["ONU1"],
          expires_at: "2026-12-23T12:00:00.000Z",
        },
      ],
    });

    const result = await settlePromiseForPayment(supabase as never, payment(), 1);
    expect(result.settled).toBe(true);
    expect(supabase.tables.payment_promises).toHaveLength(0);
    expect(enqueueOnuAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "enable", externalIds: ["ONU1"] }),
    );
    expect(enqueueOnuAction).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "disable" }),
    );
  });

  it("el vencimiento marca expired sin disable", async () => {
    const { refreshPromisesOnRead } = await import("./payment-promise");
    const supabase = createMemoryClient({
      promises: [
        {
          id: "prom-1",
          organization_id: "org-1",
          client_id: 12,
          payment_id: "pay-1",
          status: "active",
          onu_external_ids: ["ONU1"],
          expires_at: "2020-01-01T00:00:00.000Z",
          smartolt_enable_task_id: null,
        },
      ],
    });

    await refreshPromisesOnRead(supabase as never, "org-1");
    expect(supabase.tables.payment_promises[0]?.status).toBe("expired");
    expect(enqueueOnuAction).not.toHaveBeenCalled();
  });
});
