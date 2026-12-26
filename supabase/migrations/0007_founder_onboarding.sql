-- Founder onboarding, manual domain approval, archived inventory restore and
-- small revocable public pharmacist photographs (no third-party image URLs).
CREATE TABLE public.pharmacy_photos (
    pharmacy_id uuid PRIMARY KEY REFERENCES public.pharmacies(id) ON DELETE CASCADE,
    jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 16 AND 262144),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.pharmacy_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pharmacy_photos FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.pharmacy_photos FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.founder_create_pharmacy(p_slug text,p_profile jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_key text; v text; v_clean jsonb := '{}'::jsonb;
BEGIN
    IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'founder MFA required' USING ERRCODE='42501'; END IF;
    IF p_slug IS NULL OR p_slug !~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
        OR p_slug IN ('dashboard','healthz','admin','api','public','www','p','photo')
        OR p_profile IS NULL OR jsonb_typeof(p_profile) <> 'object'
    THEN RAISE EXCEPTION 'invalid pharmacy' USING ERRCODE='22023'; END IF;
    FOREACH v_key IN ARRAY ARRAY['pharmacy_name','address','drug_licence_number','licence_valid_from','licence_valid_until',
        'licence_holder_name','pharmacist_name','pharmacist_qualification','pharmacist_reg_number','pharmacist_duty_hours'] LOOP
        v := trim(p_profile->>v_key);
        IF v IS NOT NULL AND v <> '' THEN
            IF jsonb_typeof(p_profile->v_key) <> 'string' OR length(v)>300 OR v ~ '[<>[:cntrl:]]'
                THEN RAISE EXCEPTION 'invalid public profile field' USING ERRCODE='22023'; END IF;
            v_clean := v_clean || jsonb_build_object(v_key,v);
        END IF;
    END LOOP;
    IF NOT (v_clean ? 'pharmacy_name' AND v_clean ? 'address') THEN
        RAISE EXCEPTION 'name and address required' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.pharmacies(slug,public_profile) VALUES(p_slug,v_clean) RETURNING id INTO v_id;
    INSERT INTO public.audit_logs(actor_user_id,actor_role,pharmacy_id,action)
        VALUES(auth.uid(),'founder',v_id,'pharmacy.create');
    RETURN v_id;
END $$;

-- Auth invitations are sent via the trusted Supabase admin console. No admin
-- key is stored in the Worker; this attaches an already provisioned user.
CREATE OR REPLACE FUNCTION public.founder_link_owner(p_pharmacy_id uuid,p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'founder MFA required' USING ERRCODE='42501'; END IF;
    IF NOT EXISTS(SELECT 1 FROM public.pharmacies WHERE id=p_pharmacy_id)
       OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id)
    THEN RAISE EXCEPTION 'pharmacy or invited account missing' USING ERRCODE='22023'; END IF;
    INSERT INTO public.user_roles(user_id,role,pharmacy_id,status) VALUES(p_user_id,'pharmacy_owner',p_pharmacy_id,'active');
    INSERT INTO public.audit_logs(actor_user_id,actor_role,pharmacy_id,action,metadata)
        VALUES(auth.uid(),'founder',p_pharmacy_id,'owner.link',jsonb_build_object('user_id',p_user_id));
END $$;

CREATE OR REPLACE FUNCTION public.founder_set_domain(p_pharmacy_id uuid,p_hostname text,p_verified boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_hostname text := lower(trim(p_hostname)); v_id uuid;
BEGIN
    IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'founder MFA required' USING ERRCODE='42501'; END IF;
    IF v_hostname IS NULL OR v_hostname !~ '^[a-z0-9][a-z0-9.-]*\.[a-z0-9]+$' OR length(v_hostname)>253
        OR p_verified IS NULL THEN RAISE EXCEPTION 'invalid hostname' USING ERRCODE='22023'; END IF;
    SELECT pharmacy_id INTO v_id FROM public.pharmacy_domains WHERE lower(hostname)=v_hostname FOR UPDATE;
    IF FOUND AND v_id<>p_pharmacy_id THEN RAISE EXCEPTION 'hostname belongs to another pharmacy' USING ERRCODE='23505'; END IF;
    IF FOUND THEN UPDATE public.pharmacy_domains SET verified=p_verified WHERE lower(hostname)=v_hostname;
    ELSE INSERT INTO public.pharmacy_domains(pharmacy_id,hostname,verified) VALUES(p_pharmacy_id,v_hostname,p_verified);
    END IF;
    INSERT INTO public.audit_logs(actor_user_id,actor_role,pharmacy_id,action,metadata)
        VALUES(auth.uid(),'founder',p_pharmacy_id,'domain.set',jsonb_build_object('hostname',v_hostname,'verified',p_verified));
END $$;

CREATE OR REPLACE FUNCTION public.owner_restore_inventory(p_version_id uuid,p_expected_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_pharmacy uuid := public.current_owner_pharmacy_id(); v_target public.inventory_versions%ROWTYPE; v_count integer;
BEGIN
    IF v_pharmacy IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM public.pharmacies WHERE id=v_pharmacy AND status='active' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pharmacy unavailable' USING ERRCODE='42501'; END IF;
    SELECT * INTO v_target FROM public.inventory_versions WHERE id=p_version_id AND pharmacy_id=v_pharmacy FOR UPDATE;
    IF NOT FOUND OR v_target.status<>'archived' THEN RAISE EXCEPTION 'archived version required' USING ERRCODE='22023'; END IF;
    SELECT count(*) INTO v_count FROM public.inventory_items WHERE version_id=p_version_id AND pharmacy_id=v_pharmacy;
    IF v_count<>v_target.row_count THEN RAISE EXCEPTION 'incomplete snapshot' USING ERRCODE='22023'; END IF;
    RETURN public.publish_inventory_version(v_pharmacy,p_version_id,p_expected_version_id,gen_random_uuid()::text);
END $$;

CREATE OR REPLACE FUNCTION public.founder_set_photo(p_pharmacy_id uuid,p_jpeg_base64 text,p_confirm_publication boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_jpeg bytea;
BEGIN
    IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'founder MFA required' USING ERRCODE='42501'; END IF;
    IF p_jpeg_base64 IS NULL OR length(p_jpeg_base64)>349528 OR p_confirm_publication IS DISTINCT FROM true
        THEN RAISE EXCEPTION 'photo approval and size limit required' USING ERRCODE='22023'; END IF;
    v_jpeg:=decode(p_jpeg_base64,'base64');
    IF octet_length(v_jpeg)<16 OR substring(v_jpeg from 1 for 3)<>decode('ffd8ff','hex')
        OR substring(v_jpeg from octet_length(v_jpeg)-1 for 2)<>decode('ffd9','hex')
        THEN RAISE EXCEPTION 'invalid JPEG' USING ERRCODE='22023'; END IF;
    INSERT INTO public.pharmacy_photos(pharmacy_id,jpeg) VALUES(p_pharmacy_id,v_jpeg)
        ON CONFLICT(pharmacy_id) DO UPDATE SET jpeg=EXCLUDED.jpeg,updated_at=now();
    UPDATE public.pharmacies SET public_profile=public_profile||'{"pharmacist_photo_url":"managed"}'::jsonb WHERE id=p_pharmacy_id;
    INSERT INTO public.audit_logs(actor_user_id,actor_role,pharmacy_id,action)
        VALUES(auth.uid(),'founder',p_pharmacy_id,'photo.publish');
END $$;

CREATE OR REPLACE FUNCTION public.founder_remove_photo(p_pharmacy_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
    IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'founder MFA required' USING ERRCODE='42501'; END IF;
    DELETE FROM public.pharmacy_photos WHERE pharmacy_id=p_pharmacy_id;
    UPDATE public.pharmacies SET public_profile=public_profile-'pharmacist_photo_url' WHERE id=p_pharmacy_id;
    INSERT INTO public.audit_logs(actor_user_id,actor_role,pharmacy_id,action)
        VALUES(auth.uid(),'founder',p_pharmacy_id,'photo.remove');
END $$;

CREATE OR REPLACE FUNCTION public.get_public_photo(p_lookup text,p_is_hostname boolean)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
    SELECT encode(f.jpeg,'base64') FROM public.pharmacy_photos f JOIN public.pharmacies p ON p.id=f.pharmacy_id
    WHERE p.status='active' AND ((NOT p_is_hostname AND p.slug=lower(trim(p_lookup)))
        OR (p_is_hostname AND EXISTS(SELECT 1 FROM public.pharmacy_domains d
            WHERE d.pharmacy_id=p.id AND d.verified AND lower(d.hostname)=lower(trim(p_lookup))))) LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_public_pharmacy_by_host(p_hostname text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
    SELECT public.get_public_pharmacy(p.slug) FROM public.pharmacies p JOIN public.pharmacy_domains d ON d.pharmacy_id=p.id
    WHERE p.status='active' AND d.verified AND lower(d.hostname)=lower(trim(p_hostname)) LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.founder_create_pharmacy(text,jsonb),public.founder_link_owner(uuid,uuid),
    public.founder_set_domain(uuid,text,boolean),public.owner_restore_inventory(uuid,uuid),
    public.founder_set_photo(uuid,text,boolean),public.founder_remove_photo(uuid)
    FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.founder_create_pharmacy(text,jsonb),public.founder_link_owner(uuid,uuid),
    public.founder_set_domain(uuid,text,boolean),public.owner_restore_inventory(uuid,uuid),
    public.founder_set_photo(uuid,text,boolean),public.founder_remove_photo(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.get_public_photo(text,boolean),public.get_public_pharmacy_by_host(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_photo(text,boolean),public.get_public_pharmacy_by_host(text) TO anon,authenticated;
