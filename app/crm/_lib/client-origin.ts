export type ClientBillingOrigin = "sae" | "wispro" | "migrado" | "sin_ficha";

export type ClientOriginSource = {
  wispro_id?: string | null;
  sae_abonado_id?: string | null;
} | null | undefined;

const hasId = (value: string | null | undefined) => Boolean(String(value || "").trim());

export const clientBillingOrigin = (
  client: ClientOriginSource,
): ClientBillingOrigin => {
  const wispro = hasId(client?.wispro_id);
  const sae = hasId(client?.sae_abonado_id);
  if (wispro && sae) return "migrado";
  if (sae) return "sae";
  if (wispro) return "wispro";
  return "sin_ficha";
};

export const CLIENT_ORIGIN_LABEL: Record<ClientBillingOrigin, string> = {
  sae: "SAE",
  wispro: "Wispro",
  migrado: "Wispro → SAE",
  sin_ficha: "Sin ficha",
};
