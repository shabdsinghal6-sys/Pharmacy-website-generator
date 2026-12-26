-- Run only against a disposable migrated PostgreSQL database.
BEGIN;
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
ROLLBACK;
