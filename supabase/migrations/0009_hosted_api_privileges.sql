-- Explicit least-privilege grants: hosted Supabase may grant table and function
-- rights directly to API roles, in addition to PostgreSQL's PUBLIC defaults.
-- All data mutations must pass through validated, audited RPCs.
REVOKE ALL ON TABLE public.pharmacies, public.pharmacy_private_details,
  public.user_roles, public.inventory_versions, public.inventory_items,
  public.audit_logs, public.deployments, public.pharmacy_domains,
  public.pharmacy_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.pharmacies, public.user_roles,
  public.inventory_versions, public.inventory_items, public.audit_logs TO authenticated;
REVOKE ALL ON FUNCTION public.current_owner_pharmacy_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.validate_inventory_item_tenant() FROM PUBLIC, anon, authenticated;
-- Trigger execution doesn't require an API caller to hold EXECUTE.
-- The three public disclosure RPCs intentionally remain callable by anon.
-- Index foreign keys flagged by hosted PostgreSQL performance advisor.
CREATE INDEX IF NOT EXISTS audit_logs_actor_user_idx ON public.audit_logs(actor_user_id);
CREATE INDEX IF NOT EXISTS deployments_deployed_by_idx ON public.deployments(deployed_by);
CREATE INDEX IF NOT EXISTS deployments_pharmacy_idx ON public.deployments(pharmacy_id);
CREATE INDEX IF NOT EXISTS inventory_items_pharmacy_idx ON public.inventory_items(pharmacy_id);
CREATE INDEX IF NOT EXISTS inventory_versions_published_by_idx ON public.inventory_versions(published_by);
CREATE INDEX IF NOT EXISTS pharmacies_active_version_idx ON public.pharmacies(active_inventory_version_id);
CREATE INDEX IF NOT EXISTS pharmacy_domains_pharmacy_idx ON public.pharmacy_domains(pharmacy_id);
CREATE INDEX IF NOT EXISTS user_roles_pharmacy_idx ON public.user_roles(pharmacy_id);
