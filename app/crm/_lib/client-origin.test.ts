import { describe, expect, it } from "vitest";
import { clientBillingOrigin } from "./client-origin";

describe("clientBillingOrigin", () => {
  it("marca SAE cuando solo hay abonado SAE", () => {
    expect(clientBillingOrigin({ sae_abonado_id: "a-1" })).toBe("sae");
  });

  it("marca Wispro cuando solo hay id viejo", () => {
    expect(clientBillingOrigin({ wispro_id: "w-1" })).toBe("wispro");
  });

  it("marca la misma persona cuando tiene los dos ids", () => {
    expect(
      clientBillingOrigin({ wispro_id: "w-1", sae_abonado_id: "a-1" }),
    ).toBe("migrado");
  });

  it("marca sin ficha cuando no hay ids", () => {
    expect(clientBillingOrigin({ wispro_id: "  ", sae_abonado_id: null })).toBe(
      "sin_ficha",
    );
    expect(clientBillingOrigin(null)).toBe("sin_ficha");
  });
});
