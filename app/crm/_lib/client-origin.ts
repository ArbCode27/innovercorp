export type ClientBillingOrigin = "sae" | "sin_ficha";

export type ClientOriginSource = {
  wispro_id?: string | null;
  sae_abonado_id?: string | null;
} | null | undefined;

const hasId = (value: string | null | undefined) =>
  Boolean(String(value || "").trim());

/** Solo SAE cuenta como ficha de facturación; Wispro ya no vincula. */
export const clientBillingOrigin = (
  client: ClientOriginSource,
): ClientBillingOrigin => {
  if (hasId(client?.sae_abonado_id)) return "sae";
  return "sin_ficha";
};

export const CLIENT_ORIGIN_LABEL: Record<ClientBillingOrigin, string> = {
  sae: "SAE",
  sin_ficha: "Sin ficha",
};
