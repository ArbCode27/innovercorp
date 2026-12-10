-- Órdenes de instalación (prospectos, sin cliente obligatorio).
-- public_id inicia en 5000 para no chocar con tickets (2000+).

CREATE SEQUENCE IF NOT EXISTS public.crm_installations_public_id_seq START WITH 5000;

CREATE OR REPLACE FUNCTION public.nextval_crm_installations_public_id()
RETURNS bigint AS $$
BEGIN
  RETURN nextval('public.crm_installations_public_id_seq');
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS public.crm_installation_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_id integer NOT NULL DEFAULT nextval('public.crm_installations_public_id_seq'),
  contact_name text NOT NULL,
  contact_phone text,
  contact_phone_last10 text,
  contact_document text,
  contact_email text,
  crm_client_id bigint,
  conversation_id bigint,
  address_text text NOT NULL,
  maps_url text,
  latitude double precision,
  longitude double precision,
  city text,
  neighborhood text,
  title text NOT NULL DEFAULT 'Instalación nueva',
  description text,
  notes text,
  priority text NOT NULL DEFAULT 'medium'
    CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'scheduled', 'done', 'cancelled')),
  employee_id text,
  employee_name text,
  employee_phone text,
  employee_phone_last10 text,
  employee_document text,
  employee_document_digits text,
  window_start timestamptz,
  window_end timestamptz,
  closed_at timestamptz,
  resolution_notes text,
  resolution_observation text,
  resolution_solution text,
  created_by bigint REFERENCES public.agents(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_installation_orders_public_id_unique UNIQUE (public_id)
);

CREATE OR REPLACE FUNCTION public.set_crm_installation_order_defaults()
RETURNS trigger AS $$
BEGIN
  IF NEW.public_id IS NULL OR NEW.public_id <= 0 THEN
    NEW.public_id := nextval('public.crm_installations_public_id_seq');
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_set_crm_installation_order_defaults
  ON public.crm_installation_orders;
CREATE TRIGGER trigger_set_crm_installation_order_defaults
  BEFORE INSERT ON public.crm_installation_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_crm_installation_order_defaults();

CREATE OR REPLACE FUNCTION public.touch_crm_installation_order_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_touch_crm_installation_order_updated_at
  ON public.crm_installation_orders;
CREATE TRIGGER trigger_touch_crm_installation_order_updated_at
  BEFORE UPDATE ON public.crm_installation_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_crm_installation_order_updated_at();

CREATE TABLE IF NOT EXISTS public.crm_installation_order_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_order_id uuid NOT NULL
    REFERENCES public.crm_installation_orders(id) ON DELETE CASCADE,
  media_url text NOT NULL,
  media_kind text NOT NULL DEFAULT 'facade'
    CHECK (media_kind IN ('facade', 'other')),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS crm_installation_orders_status_idx
  ON public.crm_installation_orders (status, created_at DESC);

CREATE INDEX IF NOT EXISTS crm_installation_orders_employee_pending_idx
  ON public.crm_installation_orders (employee_id, status)
  WHERE employee_id IS NOT NULL
    AND status IN ('open', 'scheduled');

CREATE INDEX IF NOT EXISTS crm_installation_orders_phone_last10_idx
  ON public.crm_installation_orders (employee_phone_last10)
  WHERE employee_phone_last10 IS NOT NULL
    AND status IN ('open', 'scheduled');

CREATE INDEX IF NOT EXISTS crm_installation_orders_contact_phone_idx
  ON public.crm_installation_orders (contact_phone_last10)
  WHERE contact_phone_last10 IS NOT NULL;

CREATE INDEX IF NOT EXISTS crm_installation_orders_crm_client_idx
  ON public.crm_installation_orders (crm_client_id)
  WHERE crm_client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS crm_installation_order_media_order_idx
  ON public.crm_installation_order_media (installation_order_id, sort_order);

ALTER TABLE public.crm_installation_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_installation_order_media ENABLE ROW LEVEL SECURITY;
