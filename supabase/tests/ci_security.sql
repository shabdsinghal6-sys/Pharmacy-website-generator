-- Run only against a disposable migrated PostgreSQL database.
BEGIN;
-- Hosted platforms may grant broad defaults, including TRUNCATE (not governed by RLS).
DO $$ DECLARE tbl text; role_name text; privilege_name text; BEGIN
 FOREACH tbl IN ARRAY ARRAY['pharmacies','pharmacy_private_details','user_roles','inventory_versions','inventory_items','audit_logs','deployments','pharmacy_domains','pharmacy_photos'] LOOP
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
   FOREACH privilege_name IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES'] LOOP
    IF has_table_privilege(role_name,'public.'||tbl,privilege_name) THEN RAISE EXCEPTION 'unexpected table grant: % % %',role_name,tbl,privilege_name; END IF;
   END LOOP;
  END LOOP;
  IF has_table_privilege('anon','public.'||tbl,'SELECT') THEN RAISE EXCEPTION 'anon direct SELECT: %',tbl; END IF;
 END LOOP;
 IF has_function_privilege('anon','public.current_owner_pharmacy_id()','EXECUTE') OR has_function_privilege('anon','public.validate_inventory_item_tenant()','EXECUTE') OR has_function_privilege('authenticated','public.validate_inventory_item_tenant()','EXECUTE') THEN RAISE EXCEPTION 'unnecessary helper RPC grant'; END IF;
END $$;
INSERT INTO auth.users(id) VALUES ('10000000-0000-0000-0000-000000000001'),('10000000-0000-0000-0000-000000000002'),('10000000-0000-0000-0000-000000000003');
INSERT INTO public.pharmacies(id,slug,status,public_profile) VALUES
 ('20000000-0000-0000-0000-000000000001','alpha-rx','active','{"pharmacy_name":"Alpha","private_note":"never disclose"}'),
 ('20000000-0000-0000-0000-000000000002','beta-rx','active','{"pharmacy_name":"Beta"}');
INSERT INTO public.user_roles(user_id,role,pharmacy_id) VALUES
 ('10000000-0000-0000-0000-000000000001','pharmacy_owner','20000000-0000-0000-0000-000000000001'),
 ('10000000-0000-0000-0000-000000000002','pharmacy_owner','20000000-0000-0000-0000-000000000002'),
 ('10000000-0000-0000-0000-000000000003','founder',NULL);

SET LOCAL ROLE anon;
DO $$ BEGIN
 IF public.get_public_pharmacy('alpha-rx')->'public_profile' ? 'private_note' THEN RAISE EXCEPTION 'private profile leaked'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
DO $$
DECLARE v jsonb; d uuid; second_d uuid;
BEGIN
 IF (SELECT count(*) FROM public.pharmacies) <> 1 THEN RAISE EXCEPTION 'tenant isolation failed'; END IF;
 IF has_function_privilege('authenticated','public.publish_inventory_version(uuid,uuid,uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'direct publish bypass'; END IF;
 v := public.stage_owner_inventory('[{"medicine_name":"A","strength":"1mg","manufacturer":"B","quantity":3}]',repeat('a',64),'first-test-key-0001');
 d := (v->>'draft_id')::uuid;
 IF (v->>'added')::int <> 1 OR public.get_public_pharmacy('alpha-rx')->'inventory' <> '[]'::jsonb THEN RAISE EXCEPTION 'staging affected live inventory'; END IF;
 PERFORM public.confirm_owner_inventory(d,false);
 IF jsonb_array_length(public.get_public_pharmacy('alpha-rx')->'inventory') <> 1 THEN RAISE EXCEPTION 'publication failed'; END IF;
 v := public.stage_owner_inventory('[{"medicine_name":"C","strength":"1mg","manufacturer":"B","quantity":4}]',repeat('b',64),'second-test-key-0002');
 second_d := (v->>'draft_id')::uuid;
 IF (v->>'removed')::int <> 1 THEN RAISE EXCEPTION 'diff wrong'; END IF;
 BEGIN
   PERFORM public.confirm_owner_inventory(second_d,false);
   RAISE EXCEPTION 'unconfirmed deletion accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL;
 END;
 PERFORM public.confirm_owner_inventory(second_d,true);
 IF public.get_public_pharmacy('alpha-rx')->'inventory'->0->>'medicine_name' <> 'C' THEN RAISE EXCEPTION 'confirmed replacement failed'; END IF;
 PERFORM set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000002","aal":"aal1"}',true);
 BEGIN
   PERFORM public.confirm_owner_inventory(d,true);
   RAISE EXCEPTION 'cross-tenant publication accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $$;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000003","aal":"aal1"}',true);
DO $$ BEGIN
 IF public.is_active_founder() THEN RAISE EXCEPTION 'founder bypassed MFA'; END IF;
 BEGIN
  PERFORM public.founder_set_pharmacy_status('20000000-0000-0000-0000-000000000001','suspended');
  RAISE EXCEPTION 'founder mutation bypassed MFA';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $$;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000003","aal":"aal2"}',true);
DO $$ BEGIN
 IF NOT public.is_active_founder() THEN RAISE EXCEPTION 'MFA founder blocked'; END IF;
 PERFORM public.founder_set_pharmacy_status('20000000-0000-0000-0000-000000000001','suspended');
 IF public.get_public_pharmacy('alpha-rx') IS NOT NULL THEN RAISE EXCEPTION 'suspended pharmacy exposed'; END IF;
END $$;
-- Exercise the new founder onboarding, host isolation, photo and restore paths.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000003","aal":"aal2"}',true);
DO $$
DECLARE v_id uuid; v_photo text := encode(decode('ffd8ff0000000000000000000000ffd9','hex'),'base64');
BEGIN
 v_id:=public.founder_create_pharmacy('new-rx','{"pharmacy_name":"New Rx","address":"Test","private_note":"hidden"}');
 PERFORM public.founder_update_profile(v_id,'{"pharmacy_name":"New Pharmacy"}');
 IF (SELECT public_profile->>'pharmacy_name' FROM public.pharmacies WHERE id=v_id) IS DISTINCT FROM 'New Pharmacy' THEN RAISE EXCEPTION 'profile update failed'; END IF;
 IF (SELECT public_profile ? 'private_note' FROM public.pharmacies WHERE id=v_id) THEN RAISE EXCEPTION 'private field saved'; END IF;
 BEGIN
  PERFORM public.founder_link_owner(v_id,'10000000-0000-0000-0000-000000000001');
  RAISE EXCEPTION 'existing role overwritten';
 EXCEPTION WHEN unique_violation THEN NULL;
 END;
 PERFORM public.founder_set_domain(v_id,'new.example',false);
 PERFORM public.founder_set_pharmacy_status(v_id,'active');
 IF public.get_public_pharmacy_by_host('new.example') IS NOT NULL THEN RAISE EXCEPTION 'unverified domain visible'; END IF;
 PERFORM public.founder_set_domain(v_id,'new.example',true);
 IF (public.get_public_pharmacy_by_host('new.example')->>'slug') IS DISTINCT FROM 'new-rx' THEN RAISE EXCEPTION 'verified domain missing'; END IF;
 BEGIN
  PERFORM public.founder_set_domain('20000000-0000-0000-0000-000000000002','new.example',true);
  RAISE EXCEPTION 'domain reassigned';
 EXCEPTION WHEN unique_violation THEN NULL;
 END;
 BEGIN
  PERFORM public.founder_set_photo(v_id,v_photo,false);
  RAISE EXCEPTION 'unapproved photo accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL;
 END;
 PERFORM public.founder_set_photo(v_id,v_photo,true);
 IF public.get_public_photo('new.example',true) IS DISTINCT FROM v_photo THEN RAISE EXCEPTION 'public photo missing'; END IF;
 PERFORM public.founder_remove_photo(v_id);
 IF public.get_public_photo('new.example',true) IS NOT NULL THEN RAISE EXCEPTION 'photo removal failed'; END IF;
 PERFORM public.founder_set_pharmacy_status('20000000-0000-0000-0000-000000000001','active');
END $$;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
DO $$
DECLARE archived uuid; active uuid;
BEGIN
 SELECT id INTO archived FROM public.inventory_versions WHERE status='archived' LIMIT 1;
 SELECT active_inventory_version_id INTO active FROM public.pharmacies WHERE slug='alpha-rx';
 PERFORM public.owner_restore_inventory(archived,active);
 IF (public.get_public_pharmacy('alpha-rx')->'inventory'->0->>'medicine_name') IS DISTINCT FROM 'A' THEN RAISE EXCEPTION 'owner rollback failed'; END IF;
 BEGIN
  PERFORM public.founder_create_pharmacy('bad-rx','{"pharmacy_name":"Bad","address":"Test"}');
  RAISE EXCEPTION 'owner founder privilege';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $$;
RESET ROLE;
UPDATE public.pharmacies SET status='draft' WHERE slug='alpha-rx';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
DO $$
DECLARE v jsonb;
BEGIN
 v:=public.stage_owner_inventory('[{"medicine_name":"Draft","strength":"1mg","manufacturer":"B","quantity":1}]',repeat('c',64),'draft-test-key-0003');
 PERFORM public.confirm_owner_inventory((v->>'draft_id')::uuid,true);
 IF public.get_public_pharmacy('alpha-rx') IS NOT NULL THEN RAISE EXCEPTION 'private draft became public'; END IF;
END $$;
ROLLBACK;
