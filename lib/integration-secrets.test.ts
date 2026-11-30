import { describe, expect, it } from "vitest";
import { decryptIntegrationSecret, encryptIntegrationSecret } from "./integration-secrets";

describe("integration secrets", () => {
  it("cifra y recupera el JSON de SAE", () => {
    process.env.INTEGRATION_SECRETS_KEY = "test-integration-secret";
    const plaintext = JSON.stringify({ apiToken: "token-1234", apiConnect: "empresa" });
    const encrypted = encryptIntegrationSecret(plaintext);

    expect(encrypted.startsWith("v1:")).toBe(true);
    expect(encrypted).not.toContain("token-1234");
    expect(decryptIntegrationSecret(encrypted)).toBe(plaintext);
  });
});