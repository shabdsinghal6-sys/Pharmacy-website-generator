-- Founder privileges require an authenticated second factor, including direct API calls.
CREATE OR REPLACE FUNCTION public.is_active_founder()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE(auth.jwt()->>'aal' = 'aal2', false) AND EXISTS (
        SELECT 1 FROM public.user_roles WHERE user_id = auth.uid()
        AND role = 'founder' AND status = 'active'
    );
$$;
REVOKE ALL ON FUNCTION public.is_active_founder() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_founder() TO authenticated;

CREATE OR REPLACE FUNCTION public.founder_set_pharmacy_status(p_pharmacy_id uuid, p_status pharmacy_status)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_old pharmacy_status;
BEGIN
    IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'founder MFA required' USING ERRCODE = '42501'; END IF;
    SELECT status INTO v_old FROM public.pharmacies WHERE id = p_pharmacy_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pharmacy not found' USING ERRCODE = 'P0002'; END IF;
    IF v_old = p_status THEN RETURN; END IF;
    UPDATE public.pharmacies SET status = p_status, updated_at = now() WHERE id = p_pharmacy_id;
    INSERT INTO public.audit_logs(actor_user_id,actor_role,pharmacy_id,action,metadata)
    VALUES (auth.uid(),'founder',p_pharmacy_id,'pharmacy.status',jsonb_build_object('previous',v_old,'next',p_status));
END;
$$;
REVOKE ALL ON FUNCTION public.founder_set_pharmacy_status(uuid,pharmacy_status) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.founder_set_pharmacy_status(uuid,pharmacy_status) TO authenticated;

CREATE OR REPLACE FUNCTION public.founder_restore_inventory(p_pharmacy_id uuid,p_version_id uuid,p_expected_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_count integer; v_target public.inventory_versions%ROWTYPE;
BEGIN
    IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'founder MFA required' USING ERRCODE = '42501'; END IF;
    PERFORM 1 FROM public.pharmacies WHERE id=p_pharmacy_id FOR UPDATE;
    SELECT * INTO v_target FROM public.inventory_versions WHERE id=p_version_id AND pharmacy_id=p_pharmacy_id FOR UPDATE;
    IF NOT FOUND OR v_target.status <> 'archived' THEN RAISE EXCEPTION 'archived version required' USING ERRCODE='22023'; END IF;
    SELECT count(*) INTO v_count FROM public.inventory_items WHERE version_id=p_version_id AND pharmacy_id=p_pharmacy_id;
    IF v_count <> v_target.row_count THEN RAISE EXCEPTION 'incomplete version' USING ERRCODE='22023'; END IF;
    RETURN public.publish_inventory_version(p_pharmacy_id,p_version_id,p_expected_version_id,gen_random_uuid()::text);
END;
$$;
REVOKE ALL ON FUNCTION public.founder_restore_inventory(uuid,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.founder_restore_inventory(uuid,uuid,uuid) TO authenticated;
