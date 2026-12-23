import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const saeRequest = vi.fn();
const searchSaeAbonados = vi.fn();
const loadSaeCredentials = vi.fn();

vi.mock("./http", () => ({
  saeRequest: (...args: unknown[]) => saeRequest(...args),
  searchSaeAbonados: (...args: unknown[]) => searchSaeAbonados(...args),
}));

vi.mock("./store", () => ({
  loadSaeCredentials: (...args: unknown[]) => loadSaeCredentials(...args),
}));

import { refreshClientBillingFromSae } from "./billing-snapshot";

type ClientRow = {
  id: number;
  name: string | null;
  cedula: string | null;
  sae_abonado_id: string | null;
  envoicing: string | null;
  plan: string | null;
  zone: string | null;
};

const credentials = {
  apiToken: "token",
  apiConnect: "connect",
  baseUrl: "https://sae.test",
};

const createSupabase = (client: ClientRow, updates: Record<string, unknown>[]) =>
  ({
    from: (table: string) => {
      if (table === "organization_integrations") {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({
                data: [{ organization_id: "org-1" }],
                error: null,
              }),
            }),
          }),
        };
      }

      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: client, error: null }),
          }),
        }),
        update: (patch: Record<string, unknown>) => {
          updates.push(patch);
          return {
            eq: async () => ({ error: null }),
          };
        },
      };
    },
  }) as unknown as SupabaseClient;

describe("refreshClientBillingFromSae", () => {
  beforeEach(() => {
    saeRequest.mockReset();
    searchSaeAbonados.mockReset();
    loadSaeCredentials.mockReset();
    loadSaeCredentials.mockResolvedValue({ credentials });
  });

  it("actualiza saldo, contrato, plan y zona al consultar SAE", async () => {
    saeRequest.mockImplementation(async (_credentials: unknown, path: string) => {
      if (path === "/v1/abonados/ab-1") {
        return {
          data: {
            abonadoId: "ab-1",
            nombreAbonado: "Ana Pérez",
            estadoContrato: "Suspendido",
            direccionServicio: "Calle 1",
            cedula: "12345678",
          },
        };
      }
      if (path === "/v1/abonados/ab-1/resumen") {
        return {
          data: {
            saldoActual: 25,
            montoPendienteConciliar: 0,
            estadoContrato: "Suspendido",
            deudaPorCategoria: { internet: 25 },
          },
        };
      }
      if (path === "/v1/abonados/ab-1/facturas?limit=20") {
        return {
          data: [
            {
              numeroDocumento: "F-100",
              fechaDocumento: "2026-12-01",
              monto: 25,
              estadoDocumento: "Pendiente",
            },
          ],
        };
      }
      if (path === "/v1/abonados/ab-1/servicios") {
        return {
          data: [
            {
              nombreServicio: "Fibra 200",
              estadoServicio: "Activo",
            },
          ],
        };
      }
      throw new Error(`ruta inesperada: ${path}`);
    });

    const updates: Record<string, unknown>[] = [];
    const snapshot = await refreshClientBillingFromSae(
      createSupabase(
        {
          id: 12,
          name: "Nombre viejo",
          cedula: "12345678",
          sae_abonado_id: "ab-1",
          envoicing: JSON.stringify({ planName: "Plan viejo" }),
          plan: "Plan viejo",
          zone: "Zona vieja",
        },
        updates,
      ),
      12,
    );

    expect(snapshot.confirmed).toBe(true);
    expect(snapshot.hasDebt).toBe(true);
    expect(snapshot.debt).toBe(25);
    expect(snapshot.contractStatus).toBe("Suspendido");
    expect(snapshot.serviceSuspended).toBe(true);
    expect(snapshot.planName).toBe("Fibra 200");
    expect(snapshot.planConfirmed).toBe(true);
    expect(snapshot.clientName).toBe("Ana Pérez");
    expect(snapshot.zone).toBe("Calle 1");
    expect(updates[0]).toMatchObject({
      name: "Ana Pérez",
      plan: "Fibra 200",
      zone: "Calle 1",
      account: "Con deuda",
    });
    expect(JSON.parse(String(updates[0]?.envoicing))).toMatchObject({
      planName: "Fibra 200",
      contractState: "Suspendido",
      facturacionConfirmada: true,
    });
  });

  it("no confirma facturación si SAE no responde saldo ni facturas", async () => {
    saeRequest.mockRejectedValue(new Error("sae_down"));

    const updates: Record<string, unknown>[] = [];
    const snapshot = await refreshClientBillingFromSae(
      createSupabase(
        {
          id: 12,
          name: "Ana",
          cedula: "12345678",
          sae_abonado_id: "ab-1",
          envoicing: JSON.stringify({
            debt: 10,
            hasDebt: true,
            source: "sae",
            facturacionConfirmada: true,
            calculatedAt: "2026-12-16T12:00:00.000Z",
          }),
          plan: "Plan viejo",
          zone: "Zona vieja",
        },
        updates,
      ),
      12,
    );

    expect(snapshot.confirmed).toBe(false);
    expect(snapshot.debt).toBeNull();
    expect(snapshot.planConfirmed).toBe(false);
    expect(updates).toEqual([]);
  });
});
