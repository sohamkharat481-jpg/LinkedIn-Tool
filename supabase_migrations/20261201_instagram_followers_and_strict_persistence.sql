-- Migration: 20261201_instagram_followers_and_strict_persistence.sql
-- Adds missing Instagram follower & contact verification columns to public.leads,
-- adds deduplication/CRM indexes, and hardens Postgres RLS WITH CHECK policies.

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'leads') THEN
        ALTER TABLE public.leads
            ADD COLUMN IF NOT EXISTS organization_id UUID,
            ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
            ADD COLUMN IF NOT EXISTS search_id UUID REFERENCES public.lead_searches(id) ON DELETE SET NULL,
            ADD COLUMN IF NOT EXISTS business_state TEXT,
            ADD COLUMN IF NOT EXISTS email_source_url TEXT,
            ADD COLUMN IF NOT EXISTS phone_verification_status TEXT,
            ADD COLUMN IF NOT EXISTS email_verification_status TEXT,
            ADD COLUMN IF NOT EXISTS website_verification_status TEXT,
            ADD COLUMN IF NOT EXISTS linkedin_verification_status TEXT,
            ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS instagram_profile_status TEXT,
            ADD COLUMN IF NOT EXISTS instagram_follower_status TEXT,
            ADD COLUMN IF NOT EXISTS instagram_followers INTEGER,
            ADD COLUMN IF NOT EXISTS instagram_followers_source TEXT,
            ADD COLUMN IF NOT EXISTS instagram_followers_retrieved_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS instagram_follower_error_reason TEXT;
    END IF;
END $$;

-- Ensure indexes for deduplication, website matching, and CRM client queries
CREATE INDEX IF NOT EXISTS idx_leads_workspace_website ON public.leads(workspace_id, business_website);
CREATE INDEX IF NOT EXISTS idx_leads_workspace_email ON public.leads(workspace_id, business_email);
CREATE INDEX IF NOT EXISTS idx_leads_workspace_ig_followers ON public.leads(workspace_id, instagram_followers);
CREATE INDEX IF NOT EXISTS idx_client_leads_workspace_client ON public.client_leads(workspace_id, client_id);

-- Helper function (non-recursive SECURITY DEFINER) to check workspace authorization cleanly
CREATE OR REPLACE FUNCTION public.user_has_workspace_access(target_workspace_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.workspaces w
    WHERE w.id = target_workspace_id
      AND (
        w.owner_id = auth.uid()::text
        OR EXISTS (
          SELECT 1 FROM public.users u
          WHERE u.id = auth.uid()::text
            AND u.workspace_id = w.id
        )
        OR (
          w.organization_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM public.team_members tm
            WHERE tm.organization_id = w.organization_id
              AND tm.user_id = auth.uid()::text
          )
        )
      )
  );
$$;

ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_searches ENABLE ROW LEVEL SECURITY;

-- Workspaces: explicit USING + WITH CHECK
DROP POLICY IF EXISTS "Tenant isolation for workspaces" ON public.workspaces;
CREATE POLICY "Tenant isolation for workspaces" ON public.workspaces
  FOR ALL
  USING (
    owner_id = auth.uid()::text
    OR public.user_has_workspace_access(id)
  )
  WITH CHECK (
    owner_id = auth.uid()::text
    OR public.user_has_workspace_access(id)
  );

-- Users: non-recursive self + workspace visibility and self update/insert
DROP POLICY IF EXISTS "Users can read self and workspace members" ON public.users;
CREATE POLICY "Users can read self and workspace members" ON public.users
  FOR SELECT
  USING (
    id = auth.uid()::text
    OR public.user_has_workspace_access(workspace_id)
  );

DROP POLICY IF EXISTS "Users can insert self" ON public.users;
CREATE POLICY "Users can insert self" ON public.users
  FOR INSERT
  WITH CHECK (id = auth.uid()::text);

DROP POLICY IF EXISTS "Users can only update self within authorized workspace" ON public.users;
CREATE POLICY "Users can only update self within authorized workspace" ON public.users
  FOR UPDATE
  USING (id = auth.uid()::text)
  WITH CHECK (id = auth.uid()::text);

-- Clients: explicit USING + WITH CHECK
DROP POLICY IF EXISTS "Tenant isolation for clients" ON public.clients;
CREATE POLICY "Tenant isolation for clients" ON public.clients
  FOR ALL
  USING (public.user_has_workspace_access(workspace_id))
  WITH CHECK (public.user_has_workspace_access(workspace_id));

-- Leads: explicit USING + WITH CHECK
DROP POLICY IF EXISTS "Tenant isolation for leads" ON public.leads;
CREATE POLICY "Tenant isolation for leads" ON public.leads
  FOR ALL
  USING (public.user_has_workspace_access(workspace_id))
  WITH CHECK (public.user_has_workspace_access(workspace_id));

-- Client leads junction: explicit USING + WITH CHECK
DROP POLICY IF EXISTS "Tenant isolation for client_leads" ON public.client_leads;
CREATE POLICY "Tenant isolation for client_leads" ON public.client_leads
  FOR ALL
  USING (public.user_has_workspace_access(workspace_id))
  WITH CHECK (public.user_has_workspace_access(workspace_id));

-- Lead searches: explicit USING + WITH CHECK
DROP POLICY IF EXISTS "Tenant isolation for lead_searches" ON public.lead_searches;
CREATE POLICY "Tenant isolation for lead_searches" ON public.lead_searches
  FOR ALL
  USING (public.user_has_workspace_access(workspace_id))
  WITH CHECK (public.user_has_workspace_access(workspace_id));
