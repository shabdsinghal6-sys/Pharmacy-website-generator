-- 0002_custom_domains.sql
-- Option C: Map pharmacy-owned custom hostnames (e.g. sunrisemedical.com)
-- to a pharmacy record with strict RLS.

CREATE TABLE pharmacy_domains (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pharmacy_id uuid NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,
    hostname text NOT NULL UNIQUE CHECK (hostname ~ '^[a-z0-9](?:[a-z0-9.-]{1,251}[a-z0-9])$'),
    verified boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_pharmacy_domains_lookup ON pharmacy_domains(lower(hostname)) WHERE verified = true;

ALTER TABLE pharmacy_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE pharmacy_domains FORCE ROW LEVEL SECURITY;

-- Only active founders can manage custom domain mappings
CREATE POLICY pharmacy_domains_founder_all ON pharmacy_domains
    FOR ALL USING (public.is_active_founder())
    WITH CHECK (public.is_active_founder());

-- Upgrade public lookup RPC to resolve either a slug OR a verified custom hostname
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

GRANT EXECUTE ON FUNCTION public.get_public_pharmacy(text) TO anon, authenticated;
