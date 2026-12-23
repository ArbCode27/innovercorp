import { describe, expect, it } from "vitest";
import {
  BILLING_TTL_MS,
  CONVERSATION_START_GAP_MS,
  buildBillingIdentityLines,
  buildBillingSnapshot,
  formatPendingInvoiceLabel,
  isConversationStart,
  isOpenInvoiceStatus,
  quoteableDebtUsd,
  readInvoiceList,
  readStoredBillingSnapshot,
  serializeBillingEnvoicing,
  shouldRefreshClientBilling,
} from "./billing-snapshot";

const now = Date.parse("2026-12-16T12:00:00.000Z");

describe("buildBillingSnapshot", () => {
  it("trata una factura pendiente como deuda aunque el saldo venga en cero", () => {
    const snapshot = buildBillingSnapshot({
      saldoActual: 0,
      montoPendienteConciliar: 0,
      categoryDebt: 0,
      contractStatus: "Activo",
      invoicesConfirmed: true,
      invoices: [
        {
          numero: "F-100",
          fecha: "2026-12-01",
          monto: 25,
          estado: "Pendiente",
        },
      ],
    });

    expect(snapshot.hasDebt).toBe(true);
    expect(snapshot.clear).toBe(false);
    expect(snapshot.debt).toBe(25);
    expect(snapshot.account).toBe("Con deuda");
    expect(snapshot.pendingInvoice?.numero).toBe("F-100");
    expect(formatPendingInvoiceLabel(snapshot.pendingInvoice)).toContain("F-100");
    expect(quoteableDebtUsd(snapshot)).toBe(25);
  });

  it("no convierte un contrato activo en al día si no se leyeron las facturas", () => {
    const snapshot = buildBillingSnapshot({
      saldoActual: 0,
      montoPendienteConciliar: 0,
      categoryDebt: null,
      contractStatus: "Activo",
      invoicesConfirmed: false,
      invoices: [],
    });

    expect(snapshot.clear).toBe(false);
    expect(snapshot.account).toBeNull();
    expect(snapshot.hasDebt).toBe(false);
    expect(quoteableDebtUsd(snapshot)).toBeNull();
  });

  it("permite decir al día solo con saldo cero y facturas pagadas", () => {
    const snapshot = buildBillingSnapshot({
      saldoActual: 0,
      montoPendienteConciliar: 0,
      categoryDebt: 0,
      contractStatus: "Activo",
      invoicesConfirmed: true,
      invoices: [
        {
          numero: "F-99",
          fecha: "2026-11-01",
          monto: 20,
          estado: "Pagada",
        },
      ],
    });

    expect(snapshot.clear).toBe(true);
    expect(snapshot.account).toBe("Al día");
    expect(snapshot.hasDebt).toBe(false);
    expect(quoteableDebtUsd(snapshot)).toBe(0);
  });

  it("no dice al día cuando hay un pago pendiente de conciliar", () => {
    const snapshot = buildBillingSnapshot({
      saldoActual: 0,
      montoPendienteConciliar: 12,
      categoryDebt: 0,
      contractStatus: "Activo",
      invoicesConfirmed: true,
      invoices: [],
    });

    expect(snapshot.clear).toBe(false);
    expect(snapshot.paymentInReview).toBe(true);
    expect(snapshot.account).toBeNull();
  });

  it("usa el saldo cuando es mayor que la factura abierta", () => {
    const snapshot = buildBillingSnapshot({
      saldoActual: 40,
      montoPendienteConciliar: 0,
      categoryDebt: 0,
      contractStatus: "Suspendido",
      invoicesConfirmed: true,
      invoices: [
        { numero: "F-1", fecha: "2026-12-02", monto: 15, estado: "Vencida" },
      ],
    });

    expect(snapshot.debt).toBe(40);
    expect(snapshot.account).toBe("Con deuda");
    expect(snapshot.serviceSuspended).toBe(true);
    expect(snapshot.contractStatus).toBe("Suspendido");
  });

  it("marca el contrato suspendido aunque no haya deuda cotizable", () => {
    const snapshot = buildBillingSnapshot({
      saldoActual: 0,
      montoPendienteConciliar: 0,
      categoryDebt: 0,
      contractStatus: "Suspendido",
      invoicesConfirmed: true,
      invoices: [],
      profileConfirmed: true,
      planName: "Fibra 200",
      planConfirmed: true,
      clientName: "Ana Pérez",
      zone: "Calle 1",
    });

    expect(snapshot.clear).toBe(true);
    expect(snapshot.account).toBe("Suspendido");
    expect(snapshot.contractStatus).toBe("Suspendido");
    expect(snapshot.planName).toBe("Fibra 200");
    expect(snapshot.clientName).toBe("Ana Pérez");
  });

  it("ignora facturas anuladas", () => {
    expect(isOpenInvoiceStatus("Anulada")).toBe(false);
    expect(isOpenInvoiceStatus("Por cobrar")).toBe(true);
    expect(isOpenInvoiceStatus("")).toBe(false);
  });
});

describe("readInvoiceList", () => {
  it("lee el arreglo data de SAE", () => {
    expect(
      readInvoiceList({
        data: [
          {
            numeroDocumento: "A-1",
            fechaDocumento: "2026-12-01",
            monto: "25,50",
            estadoDocumento: "Pendiente",
          },
        ],
      }),
    ).toEqual([
      {
        numero: "A-1",
        fecha: "2026-12-01",
        monto: 25.5,
        estado: "Pendiente",
      },
    ]);
  });
});

describe("shouldRefreshClientBilling", () => {
  it("refresca al iniciar la conversación aunque la foto sea reciente", () => {
    expect(
      shouldRefreshClientBilling({
        now,
        calculatedAt: new Date(now - 60_000).toISOString(),
        messages: [
          {
            type: "in",
            sender_type: "client",
            created_at: new Date(now).toISOString(),
          },
        ],
      }),
    ).toBe(true);
  });

  it("reutiliza la foto viva en un chat que sigue en curso", () => {
    expect(
      shouldRefreshClientBilling({
        now,
        calculatedAt: new Date(now - 60_000).toISOString(),
        messages: [
          {
            type: "out",
            created_at: new Date(now - 2 * 60_000).toISOString(),
          },
          {
            type: "in",
            sender_type: "client",
            created_at: new Date(now).toISOString(),
          },
        ],
      }),
    ).toBe(false);
  });

  it("refresca si la foto superó el tiempo de vida", () => {
    expect(
      shouldRefreshClientBilling({
        now,
        calculatedAt: new Date(now - BILLING_TTL_MS - 1).toISOString(),
        messages: [
          {
            type: "out",
            created_at: new Date(now - 2 * 60_000).toISOString(),
          },
        ],
      }),
    ).toBe(true);
  });

  it("trata un silencio largo como conversación nueva e ignora el acuse", () => {
    expect(
      isConversationStart(
        [
          {
            type: "out",
            created_at: new Date(now - CONVERSATION_START_GAP_MS - 1).toISOString(),
          },
          {
            type: "out",
            created_at: new Date(now - 1000).toISOString(),
            metadata: { ai_ack: true },
          },
        ],
        now,
      ),
    ).toBe(true);
  });
});

describe("billing identity", () => {
  it("prohíbe decir que está al día cuando la factura no se confirmó", () => {
    const lines = buildBillingIdentityLines({
      recognized: true,
      conversationStart: true,
      snapshot: null,
      debtUsdLabel: "USD 0.00",
      debtBsLabel: "N/D",
      bcvRateLabel: "N/D",
    });
    expect(lines.join("\n")).toContain("facturacion_fuente: no_confirmada");
    expect(lines.join("\n")).toContain("estado_contrato_crm: no_confirmado");
    expect(lines.join("\n")).toContain("Prohibido decir que no debe");
    expect(lines.join("\n")).toContain("Saluda usando nombre_crm");
  });

  it("inyecta el estado de contrato confirmado por SAE", () => {
    const snapshot = buildBillingSnapshot({
      saldoActual: 0,
      montoPendienteConciliar: 0,
      categoryDebt: 0,
      contractStatus: "Activo",
      invoicesConfirmed: true,
      invoices: [],
    });
    const lines = buildBillingIdentityLines({
      recognized: true,
      conversationStart: true,
      snapshot,
      debtUsdLabel: "USD 0.00",
      debtBsLabel: "N/D",
      bcvRateLabel: "N/D",
    });
    expect(lines.join("\n")).toContain("estado_contrato_crm: Activo");
    expect(lines.join("\n")).toContain("facturacion_fuente: sae_en_vivo");
  });

  it("pide identificar un WhatsApp sin ficha y escalar si no está en el sistema", () => {
    const lines = buildBillingIdentityLines({
      recognized: false,
      conversationStart: true,
      snapshot: null,
      debtUsdLabel: "N/D",
      debtBsLabel: "N/D",
      bcvRateLabel: "N/D",
    });
    const text = lines.join("\n");
    expect(text).toContain("cliente_reconocido: no");
    expect(text).toContain("pide la cédula");
    expect(text).toContain("No escales todavía");
    expect(text).toContain("lookup_sae_by_cedula");
    expect(text).toContain("escalate_to_human");
  });

  it("persiste la factura pendiente y la vuelve a leer", () => {
    const snapshot = buildBillingSnapshot({
      saldoActual: 0,
      montoPendienteConciliar: 0,
      categoryDebt: 0,
      contractStatus: "Activo",
      invoicesConfirmed: true,
      abonadoId: "ab-1",
      calculatedAt: "2026-12-16T12:00:00.000Z",
      profileConfirmed: true,
      planName: "Fibra 200",
      planConfirmed: true,
      clientName: "Ana Pérez",
      zone: "Calle 1",
      invoices: [
        { numero: "F-100", fecha: "2026-12-01", monto: 25, estado: "Pendiente" },
      ],
    });
    const raw = serializeBillingEnvoicing(
      JSON.stringify({ cedula: "123", wisproCustomer: { name: "Ana" } }),
      snapshot,
    );
    const stored = readStoredBillingSnapshot(raw);
    expect(stored?.hasDebt).toBe(true);
    expect(stored?.pendingInvoice?.numero).toBe("F-100");
    expect(stored?.contractStatus).toBe("Activo");
    expect(stored?.planName).toBe("Fibra 200");
    expect(stored?.planConfirmed).toBe(true);
    expect(stored?.clientName).toBe("Ana Pérez");
    expect(stored?.zone).toBe("Calle 1");
    expect(JSON.parse(raw).cedula).toBe("123");
    expect(readStoredBillingSnapshot(JSON.stringify({ debt: 0, hasDebt: false }))).toBeNull();
  });
});
