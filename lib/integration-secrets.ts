import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "crypto";

const resolveIntegrationSecretKey = () => {
  const secret = String(
    process.env.INTEGRATION_SECRETS_KEY ||
      process.env.CRM_INTERNAL_SECRET ||
      process.env.CRM_TECHNICIAN_HMAC_SECRET ||
      "",
  ).trim();

  if (!secret) {
    throw new Error(
      "Falta INTEGRATION_SECRETS_KEY para cifrar los secretos de integraciones",
    );
  }

  return createHash("sha256").update(secret).digest();
};

export const encryptIntegrationSecret = (plaintext: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", resolveIntegrationSecretKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1:${Buffer.concat([iv, tag, encrypted]).toString("base64")}`;
};

export const decryptIntegrationSecret = (payload: string) => {
  const trimmed = payload.trim();
  if (!trimmed.startsWith("v1:")) {
    throw new Error("El secreto de la integración no tiene un formato válido");
  }

  const buffer = Buffer.from(trimmed.slice(3), "base64");
  if (buffer.length < 29) {
    throw new Error("El secreto de la integración no tiene un formato válido");
  }

  const iv = buffer.subarray(0, 12);
  const tag = buffer.subarray(12, 28);
  const encrypted = buffer.subarray(28);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    resolveIntegrationSecretKey(),
    iv,
  );
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
    "utf8",
  );
};
