-- Un cliente solo puede tener una promesa abierta, fallida o vencida a la vez.

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY organization_id, client_id
      ORDER BY created_at DESC
    ) AS rn
  FROM public.payment_promises
  WHERE status IN ('pending_enable', 'active', 'partial', 'failed', 'expired')
)
UPDATE public.payment_promises AS promise
SET status = 'cancelled',
    skip_reason = COALESCE(promise.skip_reason, 'promesa_activa')
FROM ranked
WHERE promise.id = ranked.id
  AND ranked.rn > 1;

DROP INDEX IF EXISTS public.payment_promises_one_open_per_client;

CREATE UNIQUE INDEX IF NOT EXISTS payment_promises_one_open_per_client
  ON public.payment_promises (organization_id, client_id)
  WHERE status IN ('pending_enable', 'active', 'partial', 'failed', 'expired');
