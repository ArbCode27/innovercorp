import { describe, expect, it } from "vitest";
import {
  detectInternalLeakInCustomerReply,
  PAYMENT_RECEIPT_ACK_REPLY,
  toCustomerVisibleReply,
} from "./reply-sanitizer";

const LEAKED_PAYMENT_TURN = `<think>
The tool keeps failing. The lookup returns false/true but submit keeps saying "Fallo lookup Wispro". This is a system issue. Per the rules, I should not show errors to the client. I should tag the conversation as verificacion_pago and escalate to cobranza, telling the client the receipt is registered and an advisor will validate it.

Let me check the date: the receipt is dated 01/12/2026. The office is CERRADA now; next opening is mañana (miércoles) a las 8:30 a.m.

The amount is 18.600,06 Bs. The debit is $20,00 / Bs 18.641,73.

Let me tag and escalate.
</think>

<tool_call>
<function=tag_conversation>
<parameter=tags>
verificacion_pago
</parameter>
<parameter=note>
Comprobante Banplus 18.600,06 Bs ref 00833231847 cédula 303000654 (Andres Rosa) — registro no completado por sistema, requiere validación manual.
</parameter>
</function>
</tool_call>`;

describe("toCustomerVisibleReply", () => {
  it("replaces a payment reasoning dump with one receipt confirmation", () => {
    const leak = detectInternalLeakInCustomerReply(LEAKED_PAYMENT_TURN);
    expect(leak.matched).toBe(true);

    const visible = toCustomerVisibleReply(LEAKED_PAYMENT_TURN);
    expect(visible).toEqual({
      message: PAYMENT_RECEIPT_ACK_REPLY,
      replaced: true,
      handoff: true,
      reason: "payment_receipt_ack",
    });
    expect(visible.message).toBe(
      "Recibimos tu pago. Un asesor lo validará en breve.",
    );
    expect(visible.message).not.toMatch(/<think|<tool_call|<function=/i);
  });

  it("keeps a normal Spanish payment confirmation", () => {
    const message =
      "Registramos tu comprobante de pago. Un asesor lo verificará en breve.";
    expect(toCustomerVisibleReply(message)).toEqual({
      message,
      replaced: false,
      handoff: false,
      reason: null,
    });
  });

  it("keeps the fixed receipt acknowledgement unchanged", () => {
    expect(toCustomerVisibleReply(PAYMENT_RECEIPT_ACK_REPLY).replaced).toBe(
      false,
    );
  });

  it("blocks a non-payment reasoning dump without claiming a payment", () => {
    const visible = toCustomerVisibleReply(
      "<think>Let me check the ticket status before I answer.</think>",
    );
    expect(visible.replaced).toBe(true);
    expect(visible.handoff).toBe(false);
    expect(visible.message).not.toMatch(/pago/i);
    expect(visible.message).not.toMatch(/<think/i);
  });
});
