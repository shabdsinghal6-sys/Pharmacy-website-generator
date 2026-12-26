-- 0004_security_hardening.sql
-- Security and data-integrity hardening for the shared platform.

-- Normalize custom domains before enforcing case-insensitive uniqueness.
UPDATE public.pharmacy_domains
SET hostname = lower(trim(hostname));

ALTER TABLE public.pharmacy_domains
    DROP CONSTRAINT IF EXISTS pharmacy_domains_hostname_key;

DROP INDEX IF EXISTS public.idx_pharmacy_domains_lookup;

ALTER TABLE public.pharmacy_domains
    DROP CONSTRAINT IF EXISTS pharmacy_domains_hostname_format;

ALTER TABLE public.pharmacy_domains
    ADD CONSTRAINT pharmacy_domains_hostname_format CHECK (
        char_length(hostname) BETWEEN 1 AND 253
        AND hostname ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*

CREATE UNIQUE INDEX IF NOT EXISTS pharmacy_domains_hostname_lower_unique
    ON public.pharmacy_domains (lower(hostname));

CREATE INDEX IF NOT EXISTS idx_pharmacy_domains_lookup
    ON public.pharmacy_domains(lower(hostname))
    WHERE verified = true;

-- Keep public output explicitly allowlisted. Never expose arbitrary JSON keys.
CREATE OR REPLACE FUNCTION public.get_public_pharmacy(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT jsonb_build_object(
        'slug', p.slug,
        'public_profile', jsonb_strip_nulls(jsonb_build_object(
            'pharmacy_name', p.public_profile ->> 'pharmacy_name',
            'address', p.public_profile ->> 'address',
            'drug_licence_number', p.public_profile ->> 'drug_licence_number',
            'licence_valid_from', p.public_profile ->> 'licence_valid_from',
            'licence_valid_until', p.public_profile ->> 'licence_valid_until',
            'licence_holder_name', p.public_profile ->> 'licence_holder_name',
            'pharmacist_name', p.public_profile ->> 'pharmacist_name',
            'pharmacist_qualification', p.public_profile ->> 'pharmacist_qualification',
            'pharmacist_reg_number', p.public_profile ->> 'pharmacist_reg_number',
            'pharmacist_duty_hours', p.public_profile ->> 'pharmacist_duty_hours',
            'pharmacist_photo_url', p.public_profile ->> 'pharmacist_photo_url'
        )),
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
    WHERE p.status = 'active'
      AND (
          p.slug = lower(trim(p_slug))
          OR p.id = (
              SELECT d.pharmacy_id
              FROM public.pharmacy_domains d
              WHERE lower(d.hostname) = lower(trim(p_slug))
                AND d.verified = true
              LIMIT 1
          )
      )
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_public_pharmacy(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_pharmacy(text) TO anon, authenticated;

-- Do not leave security-definer helpers executable by arbitrary database roles.
REVOKE ALL ON FUNCTION public.is_active_founder() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_owner_pharmacy_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_founder(), public.current_owner_pharmacy_id()
    TO authenticated;

-- Defensive consistency constraint for rows inserted by trusted founder tooling.
CREATE OR REPLACE FUNCTION public.validate_inventory_item_tenant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.inventory_versions v
        WHERE v.id = NEW.version_id
          AND v.pharmacy_id = NEW.pharmacy_id
    ) THEN
        RAISE EXCEPTION 'inventory item tenant/version mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS inventory_item_tenant_consistency ON public.inventory_items;
CREATE TRIGGER inventory_item_tenant_consistency
    BEFORE INSERT OR UPDATE ON public.inventory_items
    FOR EACH ROW EXECUTE FUNCTION public.validate_inventory_item_tenant();

REVOKE ALL ON FUNCTION public.validate_inventory_item_tenant() FROM PUBLIC;

    );

CREATE UNIQUE INDEX IF NOT EXISTS pharmacy_domains_hostname_lower_unique
    ON public.pharmacy_domains (lower(hostname));

CREATE INDEX IF NOT EXISTS idx_pharmacy_domains_lookup
    ON public.pharmacy_domains(lower(hostname))
    WHERE verified = true;

-- Keep public output explicitly allowlisted. Never expose arbitrary JSON keys.
CREATE OR REPLACE FUNCTION public.get_public_pharmacy(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT jsonb_build_object(
        'slug', p.slug,
        'public_profile', jsonb_strip_nulls(jsonb_build_object(
            'pharmacy_name', p.public_profile ->> 'pharmacy_name',
            'address', p.public_profile ->> 'address',
            'drug_licence_number', p.public_profile ->> 'drug_licence_number',
            'licence_valid_from', p.public_profile ->> 'licence_valid_from',
            'licence_valid_until', p.public_profile ->> 'licence_valid_until',
            'licence_holder_name', p.public_profile ->> 'licence_holder_name',
            'pharmacist_name', p.public_profile ->> 'pharmacist_name',
            'pharmacist_qualification', p.public_profile ->> 'pharmacist_qualification',
            'pharmacist_reg_number', p.public_profile ->> 'pharmacist_reg_number',
            'pharmacist_duty_hours', p.public_profile ->> 'pharmacist_duty_hours',
            'pharmacist_photo_url', p.public_profile ->> 'pharmacist_photo_url'
        )),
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
    WHERE p.status = 'active'
      AND (
          p.slug = lower(trim(p_slug))
          OR p.id = (
              SELECT d.pharmacy_id
              FROM public.pharmacy_domains d
              WHERE lower(d.hostname) = lower(trim(p_slug))
                AND d.verified = true
              LIMIT 1
          )
      )
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_public_pharmacy(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_pharmacy(text) TO anon, authenticated;

-- Do not leave security-definer helpers executable by arbitrary database roles.
REVOKE ALL ON FUNCTION public.is_active_founder() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_owner_pharmacy_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_founder(), public.current_owner_pharmacy_id()
    TO authenticated;

-- Defensive consistency constraint for rows inserted by trusted founder tooling.
CREATE OR REPLACE FUNCTION public.validate_inventory_item_tenant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.inventory_versions v
        WHERE v.id = NEW.version_id
          AND v.pharmacy_id = NEW.pharmacy_id
    ) THEN
        RAISE EXCEPTION 'inventory item tenant/version mismatch' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS inventory_item_tenant_consistency ON public.inventory_items;
CREATE TRIGGER inventory_item_tenant_consistency
    BEFORE INSERT OR UPDATE ON public.inventory_items
    FOR EACH ROW EXECUTE FUNCTION public.validate_inventory_item_tenant();

REVOKE ALL ON FUNCTION public.validate_inventory_item_tenant() FROM PUBLIC;
