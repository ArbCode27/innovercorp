ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS nro_contrato text;

CREATE INDEX IF NOT EXISTS clients_org_nro_contrato_idx
  ON public.clients (organization_id, nro_contrato)
  WHERE nro_contrato IS NOT NULL;
