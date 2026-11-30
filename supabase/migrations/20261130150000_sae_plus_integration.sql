-- SAE Plus: credenciales por organización, catálogo de cuentas, padrón y franquicias.

DO $$
DECLARE
  org_id_type text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'organizations'
  ) THEN
    CREATE TABLE public.organizations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL DEFAULT 'Principal',
      parent_organization_id uuid,
      sae_franchise_name text,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    ALTER TABLE public.organizations
      ADD CONSTRAINT organizations_parent_organization_id_fkey
      FOREIGN KEY (parent_organization_id)
      REFERENCES public.organizations (id)
      ON DELETE SET NULL;
  END IF;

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
    RAISE EXCEPTION 'organizations.id no está disponible';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'organizations' AND column_name = 'name'
  ) THEN
    EXECUTE 'ALTER TABLE public.organizations ADD COLUMN name text';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'organizations' AND column_name = 'sae_franchise_name'
  ) THEN
    EXECUTE 'ALTER TABLE public.organizations ADD COLUMN sae_franchise_name text';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'organizations' AND column_name = 'parent_organization_id'
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.organizations ADD COLUMN parent_organization_id %s',
      org_id_type
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.organizations) THEN
    INSERT INTO public.organizations (name) VALUES ('Principal');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'agents' AND column_name = 'organization_id'
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.agents ADD COLUMN organization_id %s',
      org_id_type
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'clients' AND column_name = 'organization_id'
  ) THEN
    EXECUTE format(
      'ALTER TABLE public.clients ADD COLUMN organization_id %s',
      org_id_type
    );
  END IF;

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.organization_integrations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %s NOT NULL,
      provider text NOT NULL,
      status text NOT NULL DEFAULT 'connected',
      config jsonb NOT NULL DEFAULT '{}'::jsonb,
      encrypted_secret text,
      last_verified_at timestamptz,
      last_error text,
      configured_by bigint,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (organization_id, provider)
    )
  $sql$, org_id_type);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.organization_sae_accounts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %s NOT NULL,
      id_cuba text NOT NULL,
      banco text,
      numero_cuenta text,
      receptor_bank text,
      is_active boolean NOT NULL DEFAULT true,
      sort_order integer NOT NULL DEFAULT 0,
      synced_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (organization_id, id_cuba)
    )
  $sql$, org_id_type);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.client_directory_sync_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %s NOT NULL,
      provider text NOT NULL,
      status text NOT NULL DEFAULT 'running',
      cursor text,
      page integer NOT NULL DEFAULT 0,
      counts jsonb NOT NULL DEFAULT '{}'::jsonb,
      errors jsonb NOT NULL DEFAULT '[]'::jsonb,
      franchise text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT client_directory_sync_runs_provider_check
        CHECK (provider IN ('wispro', 'sae')),
      CONSTRAINT client_directory_sync_runs_status_check
        CHECK (status IN ('running', 'done', 'incomplete', 'error'))
    )
  $sql$, org_id_type);
END $$;

ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS sae_abonado_id text,
  ADD COLUMN IF NOT EXISTS franquicia text,
  ADD COLUMN IF NOT EXISTS cedula text;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'clients'
      AND column_name = 'phone'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.clients ALTER COLUMN phone DROP NOT NULL;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS clients_org_sae_abonado_id_uidx
  ON public.clients (organization_id, sae_abonado_id)
  WHERE sae_abonado_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS clients_org_cedula_idx
  ON public.clients (organization_id, cedula)
  WHERE cedula IS NOT NULL;

CREATE INDEX IF NOT EXISTS organization_sae_accounts_org_active_idx
  ON public.organization_sae_accounts (organization_id, is_active, sort_order);

CREATE INDEX IF NOT EXISTS client_directory_sync_runs_org_idx
  ON public.client_directory_sync_runs (organization_id, provider, updated_at DESC);

ALTER TABLE public.organization_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_sae_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_directory_sync_runs ENABLE ROW LEVEL SECURITY;
