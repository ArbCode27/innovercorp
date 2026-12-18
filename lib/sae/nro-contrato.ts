/** PostgREST responde así cuando la columna todavía no se creó en la base. */
export const isMissingNroContratoColumn = (message: string | null | undefined) => {
  const text = String(message || "");
  return /nro_contrato/i.test(text) && /does not exist|no existe|schema cache/i.test(text);
};

export const withoutNroContrato = <T extends Record<string, unknown>>(row: T) => {
  const { nro_contrato: _nroContrato, ...rest } = row;
  void _nroContrato;
  return rest;
};
