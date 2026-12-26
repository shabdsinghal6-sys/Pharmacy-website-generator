-- Allow owners to prepare private draft pharmacies before activation; suspended pharmacies remain blocked.
CREATE OR REPLACE FUNCTION public.stage_owner_inventory(
    p_rows jsonb, p_source_sha256 text, p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_pharmacy uuid := public.current_owner_pharmacy_id();
    v_active uuid;
    v_id uuid;
    v_number integer;
    v_count integer;
    v_previous integer;
    v_removed integer;
    v_added integer;
    v_changed integer;
    v_existing public.inventory_versions%ROWTYPE;
BEGIN
    IF v_pharmacy IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array'
        OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 5000
        OR p_source_sha256 IS NULL OR p_source_sha256 !~ '^[0-9a-f]{64}$'
        OR p_idempotency_key IS NULL OR p_idempotency_key !~ '^[a-zA-Z0-9_-]{16,128}$'
    THEN RAISE EXCEPTION 'invalid upload' USING ERRCODE = '22023'; END IF;

    SELECT active_inventory_version_id INTO v_active FROM public.pharmacies
        WHERE id = v_pharmacy AND status IN ('draft','active') FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pharmacy unavailable' USING ERRCODE = '42501'; END IF;

    SELECT * INTO v_existing FROM public.inventory_versions
        WHERE pharmacy_id = v_pharmacy AND idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.source_file_sha256 IS DISTINCT FROM p_source_sha256 OR v_existing.status <> 'draft'
            OR v_existing.expected_active_version_id IS DISTINCT FROM v_active
        THEN RAISE EXCEPTION 'upload key already used or preview stale' USING ERRCODE = '40001'; END IF;
        v_id := v_existing.id;
    ELSE
        -- Limit pending drafts per pharmacy; supersede older unconfirmed previews.
        UPDATE public.inventory_versions SET status = 'failed'
            WHERE pharmacy_id = v_pharmacy AND status = 'draft';
        SELECT COALESCE(max(version_number), 0) + 1 INTO v_number
            FROM public.inventory_versions WHERE pharmacy_id = v_pharmacy;
        INSERT INTO public.inventory_versions
            (pharmacy_id, version_number, mode, status, row_count, source_file_sha256,
             idempotency_key, expected_active_version_id)
        VALUES (v_pharmacy, v_number, 'full_replacement', 'draft', jsonb_array_length(p_rows),
            p_source_sha256, p_idempotency_key, v_active) RETURNING id INTO v_id;

        INSERT INTO public.inventory_items
            (version_id, pharmacy_id, sku_key, medicine_name, strength, manufacturer, quantity)
        SELECT v_id, v_pharmacy,
            lower(regexp_replace(trim(r.medicine_name), '\s+', ' ', 'g')) || '::' ||
            lower(regexp_replace(trim(r.strength), '\s+', ' ', 'g')) || '::' ||
            lower(regexp_replace(trim(r.manufacturer), '\s+', ' ', 'g')),
            trim(r.medicine_name), trim(r.strength), trim(r.manufacturer), r.quantity
        FROM jsonb_to_recordset(p_rows) AS r(medicine_name text, strength text, manufacturer text, quantity integer)
        WHERE length(trim(r.medicine_name)) BETWEEN 1 AND 200
          AND length(trim(r.strength)) BETWEEN 1 AND 200
          AND length(trim(r.manufacturer)) BETWEEN 1 AND 200
          AND trim(r.medicine_name) !~ '^[=+@-]|[<>[:cntrl:]]'
          AND trim(r.strength) !~ '^[=+@-]|[<>[:cntrl:]]'
          AND trim(r.manufacturer) !~ '^[=+@-]|[<>[:cntrl:]]'
          AND r.quantity BETWEEN 0 AND 1000000;
        GET DIAGNOSTICS v_count = ROW_COUNT;
        IF v_count <> jsonb_array_length(p_rows) THEN
            RAISE EXCEPTION 'invalid inventory row' USING ERRCODE = '22023';
        END IF;
    END IF;
    SELECT count(*) INTO v_count FROM public.inventory_items WHERE version_id = v_id;
    SELECT count(*) INTO v_previous FROM public.inventory_items WHERE version_id = v_active;
    -- Compare normalized text tuples rather than legacy SKU formats.
    WITH old_items AS (
        SELECT lower(trim(medicine_name)) n, lower(trim(strength)) s, lower(trim(manufacturer)) m, quantity q
        FROM public.inventory_items WHERE version_id = v_active
    ), new_items AS (
        SELECT lower(trim(medicine_name)) n, lower(trim(strength)) s, lower(trim(manufacturer)) m, quantity q
        FROM public.inventory_items WHERE version_id = v_id
    )
    SELECT count(*) FILTER (WHERE o.n IS NULL), count(*) FILTER (WHERE n.n IS NULL),
           count(*) FILTER (WHERE o.n IS NOT NULL AND n.n IS NOT NULL AND o.q <> n.q)
        INTO v_added, v_removed, v_changed
        FROM old_items o FULL JOIN new_items n USING (n,s,m);
    RETURN jsonb_build_object('draft_id', v_id, 'row_count', v_count, 'previous_count', v_previous,
        'added', v_added, 'removed', v_removed, 'changed', v_changed);
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_owner_inventory(p_draft_id uuid, p_confirm_deletions boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_pharmacy uuid := public.current_owner_pharmacy_id();
    v_current uuid;
    v_target public.inventory_versions%ROWTYPE;
    v_removed integer;
    v_count integer;
BEGIN
    IF v_pharmacy IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
    SELECT active_inventory_version_id INTO v_current FROM public.pharmacies
        WHERE id = v_pharmacy AND status IN ('draft','active') FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pharmacy unavailable' USING ERRCODE = '42501'; END IF;
    SELECT * INTO v_target FROM public.inventory_versions
        WHERE id = p_draft_id AND pharmacy_id = v_pharmacy FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'draft not found' USING ERRCODE = '42501'; END IF;
    IF v_target.status = 'published' AND v_current = p_draft_id THEN
        RETURN jsonb_build_object('ok', true, 'idempotent_replay', true);
    END IF;
    IF v_target.status <> 'draft' OR v_target.expected_active_version_id IS DISTINCT FROM v_current
        THEN RAISE EXCEPTION 'preview stale; upload again' USING ERRCODE = '40001'; END IF;
    SELECT count(*) INTO v_count FROM public.inventory_items WHERE version_id = p_draft_id;
    IF v_count <> v_target.row_count OR v_count NOT BETWEEN 1 AND 5000
        THEN RAISE EXCEPTION 'incomplete draft' USING ERRCODE = '22023'; END IF;
    SELECT count(*) INTO v_removed FROM public.inventory_items o WHERE o.version_id = v_current
        AND NOT EXISTS (SELECT 1 FROM public.inventory_items n WHERE n.version_id = p_draft_id
            AND lower(trim(n.medicine_name)) = lower(trim(o.medicine_name))
            AND lower(trim(n.strength)) = lower(trim(o.strength))
            AND lower(trim(n.manufacturer)) = lower(trim(o.manufacturer)));
    IF v_removed > 0 AND p_confirm_deletions IS DISTINCT FROM true
        THEN RAISE EXCEPTION 'removal confirmation required' USING ERRCODE = '22023'; END IF;
    RETURN public.publish_inventory_version(v_pharmacy, p_draft_id, v_current, v_target.idempotency_key);
END;
$$;

CREATE OR REPLACE FUNCTION public.owner_restore_inventory(p_version_id uuid,p_expected_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_pharmacy uuid := public.current_owner_pharmacy_id(); v_target public.inventory_versions%ROWTYPE; v_count integer;
BEGIN
    IF v_pharmacy IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM public.pharmacies WHERE id=v_pharmacy AND status IN ('draft','active') FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pharmacy unavailable' USING ERRCODE='42501'; END IF;
    SELECT * INTO v_target FROM public.inventory_versions WHERE id=p_version_id AND pharmacy_id=v_pharmacy FOR UPDATE;
    IF NOT FOUND OR v_target.status<>'archived' THEN RAISE EXCEPTION 'archived version required' USING ERRCODE='22023'; END IF;
    SELECT count(*) INTO v_count FROM public.inventory_items WHERE version_id=p_version_id AND pharmacy_id=v_pharmacy;
    IF v_count<>v_target.row_count THEN RAISE EXCEPTION 'incomplete snapshot' USING ERRCODE='22023'; END IF;
    RETURN public.publish_inventory_version(v_pharmacy,p_version_id,p_expected_version_id,gen_random_uuid()::text);
END $$;


CREATE OR REPLACE FUNCTION public.founder_update_profile(p_pharmacy_id uuid,p_profile jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_key text;v text;v_clean jsonb := '{}'::jsonb;
BEGIN
    IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'founder MFA required' USING ERRCODE='42501'; END IF;
    IF p_profile IS NULL OR jsonb_typeof(p_profile)<>'object' THEN RAISE EXCEPTION 'invalid profile' USING ERRCODE='22023'; END IF;
    PERFORM 1 FROM public.pharmacies WHERE id=p_pharmacy_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pharmacy missing' USING ERRCODE='22023'; END IF;
    FOREACH v_key IN ARRAY ARRAY['pharmacy_name','address','drug_licence_number','licence_valid_from','licence_valid_until',
        'licence_holder_name','pharmacist_name','pharmacist_qualification','pharmacist_reg_number','pharmacist_duty_hours'] LOOP
        IF p_profile ? v_key THEN
            v:=trim(p_profile->>v_key);
            IF v IS NULL OR jsonb_typeof(p_profile->v_key)<>'string' OR length(v)>300 OR v ~ '[<>[:cntrl:]]'
            THEN RAISE EXCEPTION 'invalid public field' USING ERRCODE='22023'; END IF;
            IF v='' THEN RAISE EXCEPTION 'empty field; omit unchanged values' USING ERRCODE='22023'; END IF;
            v_clean:=v_clean||jsonb_build_object(v_key,v);
        END IF;
    END LOOP;
    UPDATE public.pharmacies SET public_profile=public_profile||v_clean,updated_at=now() WHERE id=p_pharmacy_id;
    INSERT INTO public.audit_logs(actor_user_id,actor_role,pharmacy_id,action,metadata)
        VALUES(auth.uid(),'founder',p_pharmacy_id,'pharmacy.profile_update',jsonb_build_object('fields',(SELECT jsonb_agg(key) FROM jsonb_object_keys(v_clean) AS key)));
END $$;
REVOKE ALL ON FUNCTION public.founder_update_profile(uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.founder_update_profile(uuid,jsonb) TO authenticated;
