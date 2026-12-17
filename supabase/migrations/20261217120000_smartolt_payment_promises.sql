-- SmartOLT: ONUs locales, tareas de habilitar/inhabilitar y promesas de pago de 48 h.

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
    CREATE TABLE IF NOT EXISTS public.client_onus (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %1$s NOT NULL,
      client_id bigint REFERENCES public.clients (id) ON DELETE CASCADE,
      onu_external_id text NOT NULL,
      sn text,
      olt_name text,
      administrative_status text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (organization_id, onu_external_id)
    )
  $sql$, org_id_type);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.smartolt_onu_tasks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %1$s NOT NULL,
      action text NOT NULL CHECK (action IN ('enable', 'disable')),
      mode text NOT NULL CHECK (mode IN ('async', 'sync')),
      source text NOT NULL CHECK (source IN ('manual', 'bulk_ui', 'billing')),
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'queued', 'running', 'partial', 'succeeded', 'failed')),
      requested_by bigint,
      requested_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      last_polled_at timestamptz,
      counts jsonb NOT NULL DEFAULT '{}'::jsonb,
      error text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  $sql$, org_id_type);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS public.payment_promises (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id %1$s NOT NULL,
      client_id bigint NOT NULL REFERENCES public.clients (id) ON DELETE CASCADE,
      payment_id uuid NOT NULL UNIQUE REFERENCES public.crm_payments (id) ON DELETE CASCADE,
      status text NOT NULL
        CHECK (status IN (
          'pending_enable',
          'active',
          'partial',
          'expired',
          'kept_enabled',
          'cancelled',
          'failed'
        )),
      monthly_amount numeric NOT NULL,
      paid_amount numeric NOT NULL,
      onu_external_ids text[] NOT NULL DEFAULT '{}',
      starts_at timestamptz NOT NULL,
      expires_at timestamptz NOT NULL,
      skip_reason text,
      smartolt_enable_task_id uuid REFERENCES public.smartolt_onu_tasks (id) ON DELETE SET NULL,
      smartolt_disable_task_id uuid REFERENCES public.smartolt_onu_tasks (id) ON DELETE SET NULL,
      created_by bigint,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  $sql$, org_id_type);
END $$;

CREATE TABLE IF NOT EXISTS public.smartolt_onu_task_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.smartolt_onu_tasks (id) ON DELETE CASCADE,
  onu_external_id text NOT NULL,
  client_id bigint,
  status text NOT NULL DEFAULT 'pending',
  skip_reason text,
  error_code text,
  error_message text,
  attempts integer NOT NULL DEFAULT 0,
  response jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, onu_external_id)
);

CREATE INDEX IF NOT EXISTS client_onus_client_idx
  ON public.client_onus (client_id);

CREATE INDEX IF NOT EXISTS smartolt_onu_tasks_org_status_idx
  ON public.smartolt_onu_tasks (organization_id, status, requested_at DESC);

CREATE INDEX IF NOT EXISTS smartolt_onu_task_items_open_idx
  ON public.smartolt_onu_task_items (onu_external_id, status);

CREATE INDEX IF NOT EXISTS payment_promises_org_status_idx
  ON public.payment_promises (organization_id, status, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS payment_promises_one_open_per_client
  ON public.payment_promises (organization_id, client_id)
  WHERE status IN ('pending_enable', 'active', 'partial');

ALTER TABLE public.client_onus ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smartolt_onu_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.smartolt_onu_task_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_promises ENABLE ROW LEVEL SECURITY;
