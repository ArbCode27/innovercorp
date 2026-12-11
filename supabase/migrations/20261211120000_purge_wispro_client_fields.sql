-- Limpia ficha/cache Wispro en clients. Conserva SAE y WhatsApp.
-- Anteserva cédula desde envoicing JSON cuando clients.cedula estaba vacío.

UPDATE public.clients
SET
  cedula = COALESCE(
    NULLIF(regexp_replace(COALESCE(cedula, ''), '\D', '', 'g'), ''),
    NULLIF(
      regexp_replace(
        COALESCE(
          envoicing::jsonb #>> '{wisproCustomer,national_identification_number}',
          envoicing::jsonb ->> 'cedula',
          ''
        ),
        '\D',
        '',
        'g'
      ),
      ''
    ),
    cedula
  )
WHERE
  (NULLIF(BTRIM(COALESCE(wispro_id, '')), '') IS NOT NULL
    OR NULLIF(BTRIM(COALESCE(envoicing, '')), '') IS NOT NULL)
  AND NULLIF(regexp_replace(COALESCE(cedula, ''), '\D', '', 'g'), '') IS NULL
  AND envoicing IS NOT NULL
  AND BTRIM(envoicing) <> ''
  AND envoicing ~ '^\s*\{';

UPDATE public.clients
SET
  account = CASE
    WHEN NULLIF(BTRIM(COALESCE(sae_abonado_id, '')), '') IS NULL THEN 'Prospecto'
    ELSE account
  END,
  zone = CASE
    WHEN NULLIF(BTRIM(COALESCE(sae_abonado_id, '')), '') IS NULL THEN 'Sin asignar'
    ELSE zone
  END,
  plan = CASE
    WHEN NULLIF(BTRIM(COALESCE(sae_abonado_id, '')), '') IS NULL THEN 'Sin asignar'
    ELSE plan
  END,
  wispro_id = NULL,
  envoicing = NULL
WHERE
  NULLIF(BTRIM(COALESCE(wispro_id, '')), '') IS NOT NULL
  OR NULLIF(BTRIM(COALESCE(envoicing, '')), '') IS NOT NULL;
