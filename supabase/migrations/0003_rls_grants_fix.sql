-- 0003_rls_grants_fix.sql
-- Prevent recursive RLS evaluation on user_roles when SECURITY DEFINER
-- helpers query it, and grant explicit table/function privileges to authenticated.

ALTER TABLE public.user_roles NO FORCE ROW LEVEL SECURITY;

GRANT SELECT ON public.user_roles, public.pharmacies, public.inventory_versions, public.inventory_items TO authenticated;
GRANT INSERT ON public.inventory_versions, public.inventory_items TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_founder(), public.current_owner_pharmacy_id() TO authenticated;
