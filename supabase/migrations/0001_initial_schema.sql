-- 0001_initial_schema.sql
-- Multi-tenant pharmacy website platform schema with strict PostgreSQL RLS.
-- NOTE: Requires verification on Supabase staging before any production use.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------- Enums ----------
CREATE TYPE pharmacy_status AS ENUM ('draft', 'active', 'suspended');
CREATE TYPE app_user_role AS ENUM ('founder', 'pharmacy_owner');
CREATE TYPE role_status AS ENUM ('active', 'suspended');
CREATE TYPE inventory_mode AS ENUM ('full_replacement', 'incremental', 'manual_edit', 'rollback');
CREATE TYPE inventory_version_status AS ENUM ('draft', 'published', 'archived', 'failed');
CREATE TYPE deployment_env AS ENUM ('staging', 'production');
CREATE TYPE deployment_status AS ENUM ('pending', 'verified', 'failed', 'rolled_back');

-- ---------- Core Tables ----------
CREATE TABLE pharmacies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$'),
    status pharmacy_status NOT NULL DEFAULT 'draft',
    -- Configurable approved public disclosures ONLY (never private contact/docs)
    public_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
    active_inventory_version_id uuid NULL,
    active_updated_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pharmacy_private_details (
    pharmacy_id uuid PRIMARY KEY REFERENCES pharmacies(id) ON DELETE CASCADE,
    owner_contact_phone text NULL,
    owner_contact_email text NULL,
    internal_notes text NULL,
    verification_docs_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_roles (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    role app_user_role NOT NULL,
    pharmacy_id uuid NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
    status role_status NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_roles_scope_check CHECK (
        (role = 'founder' AND pharmacy_id IS NULL)
        OR (role = 'pharmacy_owner' AND pharmacy_id IS NOT NULL)
    )
);

CREATE TABLE inventory_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pharmacy_id uuid NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
    version_number integer NOT NULL CHECK (version_number > 0),
    mode inventory_mode NOT NULL,
    status inventory_version_status NOT NULL DEFAULT 'draft',
    row_count integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
    source_file_sha256 text NULL CHECK (source_file_sha256 IS NULL OR source_file_sha256 ~ '^[0-9a-f]{64}$'),
    idempotency_key text NULL,
    published_by uuid NULL REFERENCES auth.users(id),
    published_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (pharmacy_id, version_number),
    UNIQUE (pharmacy_id, idempotency_key)
);

ALTER TABLE pharmacies
    ADD CONSTRAINT pharmacies_active_version_fk
    FOREIGN KEY (active_inventory_version_id)
    REFERENCES inventory_versions(id)
    ON DELETE SET NULL;

CREATE TABLE inventory_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id uuid NOT NULL REFERENCES inventory_versions(id) ON DELETE CASCADE,
    pharmacy_id uuid NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
    sku_key text NOT NULL CHECK (length(trim(sku_key)) > 0),
    medicine_name text NOT NULL CHECK (length(trim(medicine_name)) > 0),
    strength text NOT NULL CHECK (length(trim(strength)) > 0),
    manufacturer text NOT NULL CHECK (length(trim(manufacturer)) > 0),
    quantity integer NOT NULL CHECK (quantity >= 0 AND quantity <= 1000000),
    is_public boolean NOT NULL DEFAULT true,
    UNIQUE (version_id, sku_key)
);

CREATE INDEX idx_inventory_items_version_pharmacy ON inventory_items(version_id, pharmacy_id);
CREATE INDEX idx_inventory_items_search ON inventory_items(version_id, lower(medicine_name));

CREATE TABLE audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id uuid NULL REFERENCES auth.users(id),
    actor_role text NOT NULL,
    pharmacy_id uuid NULL REFERENCES pharmacies(id) ON DELETE SET NULL,
    action text NOT NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_pharmacy_time ON audit_logs(pharmacy_id, created_at DESC);

CREATE TABLE deployments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pharmacy_id uuid NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
    version_tag text NOT NULL,
    target_url text NOT NULL CHECK (target_url ~ '^https://'),
    environment deployment_env NOT NULL,
    status deployment_status NOT NULL DEFAULT 'pending',
    deployed_by uuid NULL REFERENCES auth.users(id),
    deployed_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Auth Helper Functions (pinned search_path) ----------
CREATE OR REPLACE FUNCTION public.is_active_founder()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.user_roles
        WHERE user_id = auth.uid()
          AND role = 'founder'
          AND status = 'active'
    );
$$;

CREATE OR REPLACE FUNCTION public.current_owner_pharmacy_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT pharmacy_id
    FROM public.user_roles
    WHERE user_id = auth.uid()
      AND role = 'pharmacy_owner'
      AND status = 'active'
    LIMIT 1;
$$;

-- ---------- Row-Level Security (ENABLED & FORCED) ----------
ALTER TABLE pharmacies ENABLE ROW LEVEL SECURITY;
ALTER TABLE pharmacies FORCE ROW LEVEL SECURITY;

ALTER TABLE pharmacy_private_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE pharmacy_private_details FORCE ROW LEVEL SECURITY;

ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_roles FORCE ROW LEVEL SECURITY;

ALTER TABLE inventory_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_items FORCE ROW LEVEL SECURITY;

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE deployments FORCE ROW LEVEL SECURITY;

-- pharmacies: founder full, owner reads own only
CREATE POLICY pharmacies_founder_all ON pharmacies
    FOR ALL USING (public.is_active_founder())
    WITH CHECK (public.is_active_founder());

CREATE POLICY pharmacies_owner_select_own ON pharmacies
    FOR SELECT USING (id = public.current_owner_pharmacy_id());

-- pharmacy_private_details: founder only (NEVER public or owner self-escalation)
CREATE POLICY private_details_founder_all ON pharmacy_private_details
    FOR ALL USING (public.is_active_founder())
    WITH CHECK (public.is_active_founder());

-- user_roles: founder manages all; owner reads own row only
CREATE POLICY user_roles_founder_all ON user_roles
    FOR ALL USING (public.is_active_founder())
    WITH CHECK (public.is_active_founder());

CREATE POLICY user_roles_self_select ON user_roles
    FOR SELECT USING (user_id = auth.uid());

-- inventory_versions: founder full; owner reads/inserts own draft versions only
CREATE POLICY inv_versions_founder_all ON inventory_versions
    FOR ALL USING (public.is_active_founder())
    WITH CHECK (public.is_active_founder());

CREATE POLICY inv_versions_owner_select ON inventory_versions
    FOR SELECT USING (pharmacy_id = public.current_owner_pharmacy_id());

CREATE POLICY inv_versions_owner_insert_draft ON inventory_versions
    FOR INSERT WITH CHECK (
        pharmacy_id = public.current_owner_pharmacy_id()
        AND status = 'draft'
        AND mode <> 'rollback'
    );

-- inventory_items: founder full; owner reads own and writes only into own DRAFT versions
CREATE POLICY inv_items_founder_all ON inventory_items
    FOR ALL USING (public.is_active_founder())
    WITH CHECK (public.is_active_founder());

CREATE POLICY inv_items_owner_select ON inventory_items
    FOR SELECT USING (pharmacy_id = public.current_owner_pharmacy_id());

CREATE POLICY inv_items_owner_insert_draft ON inventory_items
    FOR INSERT WITH CHECK (
        pharmacy_id = public.current_owner_pharmacy_id()
        AND EXISTS (
            SELECT 1
            FROM public.inventory_versions v
            WHERE v.id = version_id
              AND v.pharmacy_id = public.current_owner_pharmacy_id()
              AND v.status = 'draft'
        )
    );

-- audit_logs: append-only via RPC/founder; readable only by founder (no UPDATE/DELETE)
CREATE POLICY audit_logs_founder_select ON audit_logs
    FOR SELECT USING (public.is_active_founder());

CREATE POLICY audit_logs_founder_insert ON audit_logs
    FOR INSERT WITH CHECK (public.is_active_founder());

-- deployments: founder only
CREATE POLICY deployments_founder_all ON deployments
    FOR ALL USING (public.is_active_founder())
    WITH CHECK (public.is_active_founder());

-- ---------- Atomic Publication / Rollback RPC ----------
CREATE OR REPLACE FUNCTION public.publish_inventory_version(
    p_pharmacy_id uuid,
    p_target_version_id uuid,
    p_expected_active_version_id uuid,
    p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_is_founder boolean := public.is_active_founder();
    v_owner_pharmacy uuid := public.current_owner_pharmacy_id();
    v_role text;
    v_current_active uuid;
    v_target inventory_versions%ROWTYPE;
    v_prev_status inventory_version_status;
BEGIN
    IF NOT v_is_founder AND (v_owner_pharmacy IS NULL OR v_owner_pharmacy <> p_pharmacy_id) THEN
        RAISE EXCEPTION 'forbidden: caller cannot publish for pharmacy %', p_pharmacy_id
            USING ERRCODE = '42501';
    END IF;

    v_role := CASE WHEN v_is_founder THEN 'founder' ELSE 'pharmacy_owner' END;

    -- Lock pharmacy row to prevent concurrent swaps
    SELECT active_inventory_version_id
    INTO v_current_active
    FROM public.pharmacies
    WHERE id = p_pharmacy_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'pharmacy not found' USING ERRCODE = 'P0002';
    END IF;

    -- Idempotency: if this version already matches the key and is published, return cleanly
    SELECT * INTO v_target
    FROM public.inventory_versions
    WHERE id = p_target_version_id AND pharmacy_id = p_pharmacy_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'target inventory version not found' USING ERRCODE = 'P0002';
    END IF;

    IF v_target.status = 'published' AND v_target.idempotency_key = p_idempotency_key THEN
        RETURN jsonb_build_object(
            'ok', true,
            'idempotent_replay', true,
            'active_version_id', v_target.id
        );
    END IF;

    -- Optimistic concurrency check
    IF v_current_active IS DISTINCT FROM p_expected_active_version_id THEN
        RAISE EXCEPTION 'conflict: active inventory version changed concurrently'
            USING ERRCODE = '40001';
    END IF;

    v_prev_status := v_target.status;
    IF v_prev_status NOT IN ('draft', 'archived') THEN
        RAISE EXCEPTION 'cannot publish version in status %', v_prev_status
            USING ERRCODE = '22023';
    END IF;

    -- Archive previous active version
    IF v_current_active IS NOT NULL THEN
        UPDATE public.inventory_versions
        SET status = 'archived'
        WHERE id = v_current_active AND pharmacy_id = p_pharmacy_id;
    END IF;

    -- Promote target version atomically
    UPDATE public.inventory_versions
    SET status = 'published',
        idempotency_key = p_idempotency_key,
        published_by = auth.uid(),
        published_at = now()
    WHERE id = p_target_version_id;

    UPDATE public.pharmacies
    SET active_inventory_version_id = p_target_version_id,
        active_updated_at = now(),
        updated_at = now()
    WHERE id = p_pharmacy_id;

    INSERT INTO public.audit_logs (actor_user_id, actor_role, pharmacy_id, action, metadata)
    VALUES (
        auth.uid(),
        v_role,
        p_pharmacy_id,
        CASE WHEN v_prev_status = 'archived' THEN 'inventory.rollback' ELSE 'inventory.publish' END,
        jsonb_build_object(
            'previous_version_id', v_current_active,
            'new_version_id', p_target_version_id,
            'row_count', v_target.row_count
        )
    );

    RETURN jsonb_build_object(
        'ok', true,
        'idempotent_replay', false,
        'active_version_id', p_target_version_id,
        'previous_version_id', v_current_active
    );
END;
$$;

-- Restrict direct public execution of internal helpers; expose only minimal public read RPC
REVOKE ALL ON FUNCTION public.publish_inventory_version(uuid, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_inventory_version(uuid, uuid, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_public_pharmacy(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT jsonb_build_object(
        'slug', p.slug,
        'public_profile', p.public_profile,
        'active_updated_at', p.active_updated_at,
        'inventory', COALESCE(
            (
                SELECT jsonb_agg(
                    jsonb_build_object(
                        'medicine_name', i.medicine_name,
                        'strength', i.strength,
                        'manufacturer', i.manufacturer,
                        'quantity', i.quantity
                    )
                    ORDER BY lower(i.medicine_name), lower(i.strength), lower(i.manufacturer)
                )
                FROM public.inventory_items i
                WHERE i.version_id = p.active_inventory_version_id
                  AND i.pharmacy_id = p.id
                  AND i.is_public = true
            ),
            '[]'::jsonb
        )
    )
    FROM public.pharmacies p
    WHERE p.slug = lower(trim(p_slug))
      AND p.status = 'active'
    LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.get_public_pharmacy(text) TO anon, authenticated;
