import { describe, expect, it } from "vitest";
import { clientBillingOrigin } from "./client-origin";

describe("clientBillingOrigin", () => {
  it("marca SAE cuando hay abonado SAE", () => {
    expect(clientBillingOrigin({ sae_abonado_id: "a-1" })).toBe("sae");
  });

  it("ignora Wispro legado: sin SAE es sin ficha", () => {
    expect(clientBillingOrigin({ wispro_id: "w-1" })).toBe("sin_ficha");
    expect(
      clientBillingOrigin({ wispro_id: "w-1", sae_abonado_id: "a-1" }),
    ).toBe("sae");
  });

  it("marca sin ficha cuando no hay ids", () => {
    expect(clientBillingOrigin({ wispro_id: "  ", sae_abonado_id: null })).toBe(
      "sin_ficha",
    );
    expect(clientBillingOrigin(null)).toBe("sin_ficha");
  });
});
