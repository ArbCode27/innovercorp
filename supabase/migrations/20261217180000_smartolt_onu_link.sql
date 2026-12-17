-- Cola de vinculación de ONU por nombre y catálogo local de SmartOLT.

DO $$
DECLARE
  org_id_type text;
BEGIN
  SELECT format_type(a.atttypid, a.atttypmod)
    INTO org_id_type
  FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'organizations'
    AND a.attname = 'id'
    AND NOT a.attisdropped;

  IF org_id_type IS NULL THEN
    org_id_type := 'uuid';
  END IF;

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.smartolt_onu_catalog (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %1$s NOT NULL,
      unique_external_id text NOT NULL,
      name text,
      name_key text NOT NULL DEFAULT '',
      sn text,
      olt_name text,
      administrative_status text,
      synced_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (organization_id, unique_external_id)
    )
  $sql$, org_id_type);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.smartolt_onu_link_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %1$s NOT NULL,
      client_id bigint NOT NULL REFERENCES public.clients (id) ON DELETE CASCADE,
      status text NOT NULL DEFAULT 'pendiente'
        CHECK (status IN ('pendiente', 'vinculado', 'no_encontrado', 'conflicto')),
      name_key text NOT NULL DEFAULT '',
      onu_external_ids text[] NOT NULL DEFAULT '{}',
      message text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (organization_id, client_id)
    )
  $sql$, org_id_type);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.smartolt_onu_link_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %1$s NOT NULL,
      status text NOT NULL DEFAULT 'running'
        CHECK (status IN ('running', 'done', 'incomplete', 'error')),
      phase text NOT NULL DEFAULT 'enqueue'
        CHECK (phase IN ('enqueue', 'catalog', 'match')),
      cursor text,
      page integer NOT NULL DEFAULT 0,
      counts jsonb NOT NULL DEFAULT '{}'::jsonb,
      error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  $sql$, org_id_type);
END $$;

CREATE INDEX IF NOT EXISTS smartolt_onu_catalog_name_idx
  ON public.smartolt_onu_catalog (organization_id, name_key);

CREATE INDEX IF NOT EXISTS smartolt_onu_link_items_queue_idx
  ON public.smartolt_onu_link_items (organization_id, status, client_id);

CREATE INDEX IF NOT EXISTS smartolt_onu_link_runs_org_idx
  ON public.smartolt_onu_link_runs (organization_id, updated_at DESC);

ALTER TABLE public.smartolt_onu_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smartolt_onu_link_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smartolt_onu_link_runs ENABLE ROW LEVEL SECURITY;
