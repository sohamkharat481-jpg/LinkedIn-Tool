-- Migration: 20261201_instagram_followers_and_strict_persistence.sql
-- Description: Production-hardened migration for LinkedIn Tool:
-- 1. Adds missing Instagram follower & contact verification columns to public.leads (without injecting nonexistent organization_id).
-- 2. Safely consolidates duplicate leads & client_leads, merging all metadata and client notes/statuses without data loss.
-- 3. Ensures canonical ON CONFLICT unique constraints exist:
--    - unique_workspace_profile_url UNIQUE (workspace_id, profile_url) on public.leads
--    - unique_client_lead UNIQUE (client_id, lead_id) on public.client_leads
-- 4. Cleans up older legacy permissive RLS policies to prevent OR-bypass.
-- 5. Hardens strict multi-tenant RLS USING and WITH CHECK policies using non-recursive workspace_id ownership.
-- 6. Refreshes PostgREST schema cache.

BEGIN;

-- 1. Add missing columns to public.leads (idempotent)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'leads') THEN
        ALTER TABLE public.leads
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

-- 2. Safely consolidate duplicates on public.leads (workspace_id, profile_url) and ensure unique_workspace_profile_url
DO $$
DECLARE
    dup_group RECORD;
    canonical_id UUID;
    dup_row RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'leads') THEN
        -- Drop legacy single-column or client-scoped unique constraint if present so canonical workspace deduplication applies cleanly
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_profile_url_key' AND conrelid = 'public.leads'::regclass) THEN
            ALTER TABLE public.leads DROP CONSTRAINT leads_profile_url_key;
        END IF;

        -- Consolidate any duplicate (workspace_id, profile_url) rows before adding the unique constraint
        FOR dup_group IN (
            SELECT workspace_id, profile_url
            FROM public.leads
            WHERE workspace_id IS NOT NULL AND profile_url IS NOT NULL
            GROUP BY workspace_id, profile_url
            HAVING COUNT(*) > 1
        ) LOOP
            -- Pick the richest canonical lead row for this (workspace_id, profile_url)
            SELECT id INTO canonical_id
            FROM public.leads
            WHERE workspace_id = dup_group.workspace_id
              AND profile_url = dup_group.profile_url
            ORDER BY
              (CASE WHEN NULLIF(TRIM(business_email), '') IS NOT NULL THEN 1 ELSE 0 END +
               CASE WHEN NULLIF(TRIM(business_phone), '') IS NOT NULL THEN 1 ELSE 0 END +
               CASE WHEN NULLIF(TRIM(business_website), '') IS NOT NULL THEN 1 ELSE 0 END +
               CASE WHEN NULLIF(TRIM(instagram_username), '') IS NOT NULL THEN 1 ELSE 0 END +
               CASE WHEN instagram_followers IS NOT NULL THEN 1 ELSE 0 END) DESC,
              updated_at DESC NULLS LAST,
              created_at ASC NULLS LAST,
              id ASC
            LIMIT 1;

            FOR dup_row IN (
                SELECT *
                FROM public.leads
                WHERE workspace_id = dup_group.workspace_id
                  AND profile_url = dup_group.profile_url
                  AND id <> canonical_id
            ) LOOP
                -- Preserve any non-empty metadata from duplicate onto the canonical row
                UPDATE public.leads
                SET
                    headline = COALESCE(NULLIF(TRIM(headline), ''), NULLIF(TRIM(dup_row.headline), '')),
                    seniority = COALESCE(NULLIF(TRIM(seniority), ''), NULLIF(TRIM(dup_row.seniority), '')),
                    location = COALESCE(NULLIF(TRIM(location), ''), NULLIF(TRIM(dup_row.location), '')),
                    business_email = COALESCE(NULLIF(TRIM(business_email), ''), NULLIF(TRIM(dup_row.business_email), '')),
                    business_phone = COALESCE(NULLIF(TRIM(business_phone), ''), NULLIF(TRIM(dup_row.business_phone), '')),
                    business_website = COALESCE(NULLIF(TRIM(business_website), ''), NULLIF(TRIM(dup_row.business_website), '')),
                    business_address = COALESCE(NULLIF(TRIM(business_address), ''), NULLIF(TRIM(dup_row.business_address), '')),
                    business_city = COALESCE(NULLIF(TRIM(business_city), ''), NULLIF(TRIM(dup_row.business_city), '')),
                    business_state = COALESCE(NULLIF(TRIM(business_state), ''), NULLIF(TRIM(dup_row.business_state), '')),
                    business_country = COALESCE(NULLIF(TRIM(business_country), ''), NULLIF(TRIM(dup_row.business_country), '')),
                    latitude = COALESCE(latitude, dup_row.latitude),
                    longitude = COALESCE(longitude, dup_row.longitude),
                    email_source_url = COALESCE(NULLIF(TRIM(email_source_url), ''), NULLIF(TRIM(dup_row.email_source_url), '')),
                    linkedin_profile_url = COALESCE(NULLIF(TRIM(linkedin_profile_url), ''), NULLIF(TRIM(dup_row.linkedin_profile_url), '')),
                    contact_person = COALESCE(NULLIF(TRIM(contact_person), ''), NULLIF(TRIM(dup_row.contact_person), '')),
                    contact_page_url = COALESCE(NULLIF(TRIM(contact_page_url), ''), NULLIF(TRIM(dup_row.contact_page_url), '')),
                    contact_source = COALESCE(NULLIF(TRIM(contact_source), ''), NULLIF(TRIM(dup_row.contact_source), '')),
                    contact_verification_status = COALESCE(NULLIF(TRIM(contact_verification_status), ''), NULLIF(TRIM(dup_row.contact_verification_status), '')),
                    phone_verification_status = COALESCE(NULLIF(TRIM(phone_verification_status), ''), NULLIF(TRIM(dup_row.phone_verification_status), '')),
                    email_verification_status = COALESCE(NULLIF(TRIM(email_verification_status), ''), NULLIF(TRIM(dup_row.email_verification_status), '')),
                    website_verification_status = COALESCE(NULLIF(TRIM(website_verification_status), ''), NULLIF(TRIM(dup_row.website_verification_status), '')),
                    linkedin_verification_status = COALESCE(NULLIF(TRIM(linkedin_verification_status), ''), NULLIF(TRIM(dup_row.linkedin_verification_status), '')),
                    last_verified_at = COALESCE(last_verified_at, dup_row.last_verified_at),
                    instagram_username = COALESCE(NULLIF(TRIM(instagram_username), ''), NULLIF(TRIM(dup_row.instagram_username), '')),
                    instagram_profile_url = COALESCE(NULLIF(TRIM(instagram_profile_url), ''), NULLIF(TRIM(dup_row.instagram_profile_url), '')),
                    instagram_verification_status = COALESCE(NULLIF(TRIM(instagram_verification_status), ''), NULLIF(TRIM(dup_row.instagram_verification_status), '')),
                    instagram_source_status = COALESCE(NULLIF(TRIM(instagram_source_status), ''), NULLIF(TRIM(dup_row.instagram_source_status), '')),
                    instagram_platform_status = COALESCE(NULLIF(TRIM(instagram_platform_status), ''), NULLIF(TRIM(dup_row.instagram_platform_status), '')),
                    instagram_platform_checked_at = COALESCE(instagram_platform_checked_at, dup_row.instagram_platform_checked_at),
                    instagram_verification_evidence = COALESCE(NULLIF(TRIM(instagram_verification_evidence), ''), NULLIF(TRIM(dup_row.instagram_verification_evidence), '')),
                    instagram_discovery_source = COALESCE(NULLIF(TRIM(instagram_discovery_source), ''), NULLIF(TRIM(dup_row.instagram_discovery_source), '')),
                    instagram_last_checked_at = COALESCE(instagram_last_checked_at, dup_row.instagram_last_checked_at),
                    instagram_profile_status = COALESCE(NULLIF(TRIM(instagram_profile_status), ''), NULLIF(TRIM(dup_row.instagram_profile_status), '')),
                    instagram_follower_status = COALESCE(NULLIF(TRIM(instagram_follower_status), ''), NULLIF(TRIM(dup_row.instagram_follower_status), '')),
                    instagram_followers = COALESCE(instagram_followers, dup_row.instagram_followers),
                    instagram_followers_source = COALESCE(NULLIF(TRIM(instagram_followers_source), ''), NULLIF(TRIM(dup_row.instagram_followers_source), '')),
                    instagram_followers_retrieved_at = COALESCE(instagram_followers_retrieved_at, dup_row.instagram_followers_retrieved_at),
                    instagram_follower_error_reason = COALESCE(NULLIF(TRIM(instagram_follower_error_reason), ''), NULLIF(TRIM(dup_row.instagram_follower_error_reason), '')),
                    relevance_score = COALESCE(relevance_score, dup_row.relevance_score),
                    relevance_explanation = COALESCE(NULLIF(TRIM(relevance_explanation), ''), NULLIF(TRIM(dup_row.relevance_explanation), '')),
                    b2b_classification = COALESCE(NULLIF(TRIM(b2b_classification), ''), NULLIF(TRIM(dup_row.b2b_classification), '')),
                    client_id = COALESCE(client_id, dup_row.client_id),
                    search_id = COALESCE(search_id, dup_row.search_id),
                    updated_at = GREATEST(COALESCE(updated_at, NOW()), COALESCE(dup_row.updated_at, NOW()))
                WHERE id = canonical_id;

                -- Preserve any custom notes and outreach status from duplicate client_leads links onto canonical links
                IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'client_leads') THEN
                    UPDATE public.client_leads cl_existing
                    SET
                        notes = COALESCE(NULLIF(TRIM(cl_existing.notes), ''), NULLIF(TRIM(cl_dup.notes), '')),
                        search_id = COALESCE(cl_existing.search_id, cl_dup.search_id),
                        status = CASE
                            WHEN cl_existing.status IS NULL OR cl_existing.status = 'Not Contacted' THEN COALESCE(cl_dup.status, cl_existing.status)
                            ELSE cl_existing.status
                        END,
                        updated_at = GREATEST(COALESCE(cl_existing.updated_at, NOW()), COALESCE(cl_dup.updated_at, NOW()))
                    FROM public.client_leads cl_dup
                    WHERE cl_dup.lead_id = dup_row.id
                      AND cl_existing.client_id = cl_dup.client_id
                      AND cl_existing.lead_id = canonical_id;

                    -- Re-point client_leads associations that aren't already linked to canonical_id
                    UPDATE public.client_leads cl
                    SET lead_id = canonical_id
                    WHERE cl.lead_id = dup_row.id
                      AND NOT EXISTS (
                          SELECT 1
                          FROM public.client_leads existing_cl
                          WHERE existing_cl.client_id = cl.client_id
                            AND existing_cl.lead_id = canonical_id
                      );

                    -- Remove redundant junction rows now that canonical_id already covers that client_id
                    DELETE FROM public.client_leads
                    WHERE lead_id = dup_row.id;
                END IF;

                DELETE FROM public.leads WHERE id = dup_row.id;
            END LOOP;
        END LOOP;

        IF NOT EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conrelid = 'public.leads'::regclass
              AND contype IN ('u', 'p')
              AND (
                  conname = 'unique_workspace_profile_url'
                  OR (
                      SELECT ARRAY_AGG(att.attname::text ORDER BY att.attname::text)
                      FROM unnest(conkey) AS cols(attnum)
                      JOIN pg_attribute att ON att.attrelid = conrelid AND att.attnum = cols.attnum
                  ) = ARRAY['profile_url', 'workspace_id']
              )
        ) THEN
            ALTER TABLE public.leads
                ADD CONSTRAINT unique_workspace_profile_url UNIQUE (workspace_id, profile_url);
        END IF;
    END IF;
END $$;

-- 3. Safely deduplicate public.client_leads (client_id, lead_id) and ensure unique_client_lead
DO $$
DECLARE
    cl_group RECORD;
    canonical_cl_id UUID;
    dup_cl RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'client_leads') THEN
        FOR cl_group IN (
            SELECT client_id, lead_id
            FROM public.client_leads
            WHERE client_id IS NOT NULL AND lead_id IS NOT NULL
            GROUP BY client_id, lead_id
            HAVING COUNT(*) > 1
        ) LOOP
            SELECT id INTO canonical_cl_id
            FROM public.client_leads
            WHERE client_id = cl_group.client_id
              AND lead_id = cl_group.lead_id
            ORDER BY
              (CASE WHEN NULLIF(TRIM(notes), '') IS NOT NULL THEN 1 ELSE 0 END +
               CASE WHEN status IS NOT NULL AND status <> 'Not Contacted' THEN 1 ELSE 0 END) DESC,
              updated_at DESC NULLS LAST,
              created_at ASC NULLS LAST,
              id ASC
            LIMIT 1;

            FOR dup_cl IN (
                SELECT *
                FROM public.client_leads
                WHERE client_id = cl_group.client_id
                  AND lead_id = cl_group.lead_id
                  AND id <> canonical_cl_id
            ) LOOP
                UPDATE public.client_leads
                SET
                    notes = COALESCE(NULLIF(TRIM(notes), ''), NULLIF(TRIM(dup_cl.notes), '')),
                    search_id = COALESCE(search_id, dup_cl.search_id),
                    status = CASE
                        WHEN status IS NULL OR status = 'Not Contacted' THEN COALESCE(dup_cl.status, status)
                        ELSE status
                    END,
                    updated_at = GREATEST(COALESCE(updated_at, NOW()), COALESCE(dup_cl.updated_at, NOW()))
                WHERE id = canonical_cl_id;

                DELETE FROM public.client_leads WHERE id = dup_cl.id;
            END LOOP;
        END LOOP;

        IF NOT EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conrelid = 'public.client_leads'::regclass
              AND contype IN ('u', 'p')
              AND (
                  conname = 'unique_client_lead'
                  OR (
                      SELECT ARRAY_AGG(att.attname::text ORDER BY att.attname::text)
                      FROM unnest(conkey) AS cols(attnum)
                      JOIN pg_attribute att ON att.attrelid = conrelid AND att.attnum = cols.attnum
                  ) = ARRAY['client_id', 'lead_id']
              )
        ) THEN
            ALTER TABLE public.client_leads
                ADD CONSTRAINT unique_client_lead UNIQUE (client_id, lead_id);
        END IF;
    END IF;
END $$;

-- 4. Ensure indexes for deduplication, website matching, and CRM client queries
CREATE INDEX IF NOT EXISTS idx_leads_workspace_website ON public.leads(workspace_id, business_website);
CREATE INDEX IF NOT EXISTS idx_leads_workspace_email ON public.leads(workspace_id, business_email);
CREATE INDEX IF NOT EXISTS idx_leads_workspace_ig_followers ON public.leads(workspace_id, instagram_followers);
CREATE INDEX IF NOT EXISTS idx_client_leads_workspace_client ON public.client_leads(workspace_id, client_id);
CREATE INDEX IF NOT EXISTS idx_client_leads_lead_id ON public.client_leads(lead_id);

-- 5. Non-recursive SECURITY DEFINER helper using canonical workspace ownership (safe text cast)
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
        w.owner_id::text = auth.uid()::text
        OR EXISTS (
          SELECT 1 FROM public.users u
          WHERE u.id::text = auth.uid()::text
            AND u.workspace_id = w.id
        )
      )
  );
$$;

GRANT EXECUTE ON FUNCTION public.user_has_workspace_access(UUID) TO authenticated, anon, service_role;

ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_searches ENABLE ROW LEVEL SECURITY;

-- 6. Strict multi-tenant RLS USING + WITH CHECK policies (dropping all older legacy permissive policy names)

-- Workspaces
DROP POLICY IF EXISTS "Tenant isolation for workspaces" ON public.workspaces;
DROP POLICY IF EXISTS "Org-scoped access for workspaces" ON public.workspaces;
DROP POLICY IF EXISTS "Workspace isolation for workspaces" ON public.workspaces;
CREATE POLICY "Tenant isolation for workspaces" ON public.workspaces
  FOR ALL
  USING (
    owner_id::text = auth.uid()::text
    OR public.user_has_workspace_access(id)
  )
  WITH CHECK (
    owner_id::text = auth.uid()::text
    OR public.user_has_workspace_access(id)
  );

-- Users
DROP POLICY IF EXISTS "Users can read self and workspace members" ON public.users;
DROP POLICY IF EXISTS "Users can read self and team members" ON public.users;
CREATE POLICY "Users can read self and workspace members" ON public.users
  FOR SELECT
  USING (
    id::text = auth.uid()::text
    OR public.user_has_workspace_access(workspace_id)
  );

DROP POLICY IF EXISTS "Users can insert self" ON public.users;
CREATE POLICY "Users can insert self" ON public.users
  FOR INSERT
  WITH CHECK (id::text = auth.uid()::text);

DROP POLICY IF EXISTS "Users can only update self within authorized workspace" ON public.users;
DROP POLICY IF EXISTS "Users can update self" ON public.users;
CREATE POLICY "Users can only update self within authorized workspace" ON public.users
  FOR UPDATE
  USING (id::text = auth.uid()::text)
  WITH CHECK (id::text = auth.uid()::text);

-- Clients
DROP POLICY IF EXISTS "Tenant isolation for clients" ON public.clients;
DROP POLICY IF EXISTS "Org-scoped access for clients" ON public.clients;
DROP POLICY IF EXISTS "Workspace isolation for clients" ON public.clients;
CREATE POLICY "Tenant isolation for clients" ON public.clients
  FOR ALL
  USING (public.user_has_workspace_access(workspace_id))
  WITH CHECK (public.user_has_workspace_access(workspace_id));

-- Leads
DROP POLICY IF EXISTS "Tenant isolation for leads" ON public.leads;
DROP POLICY IF EXISTS "Org-scoped access for leads" ON public.leads;
DROP POLICY IF EXISTS "Workspace isolation for leads" ON public.leads;
CREATE POLICY "Tenant isolation for leads" ON public.leads
  FOR ALL
  USING (public.user_has_workspace_access(workspace_id))
  WITH CHECK (public.user_has_workspace_access(workspace_id));

-- Client Leads
DROP POLICY IF EXISTS "Tenant isolation for client_leads" ON public.client_leads;
DROP POLICY IF EXISTS "Org-scoped access for client_leads" ON public.client_leads;
DROP POLICY IF EXISTS "Workspace isolation for client_leads" ON public.client_leads;
CREATE POLICY "Tenant isolation for client_leads" ON public.client_leads
  FOR ALL
  USING (
    public.user_has_workspace_access(workspace_id)
    AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = client_leads.client_id
        AND c.workspace_id = client_leads.workspace_id
    )
    AND EXISTS (
      SELECT 1 FROM public.leads l
      WHERE l.id = client_leads.lead_id
        AND l.workspace_id = client_leads.workspace_id
    )
  )
  WITH CHECK (
    public.user_has_workspace_access(workspace_id)
    AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = client_leads.client_id
        AND c.workspace_id = client_leads.workspace_id
    )
    AND EXISTS (
      SELECT 1 FROM public.leads l
      WHERE l.id = client_leads.lead_id
        AND l.workspace_id = client_leads.workspace_id
    )
  );

-- Lead Searches
DROP POLICY IF EXISTS "Tenant isolation for lead_searches" ON public.lead_searches;
DROP POLICY IF EXISTS "Org-scoped access for lead_searches" ON public.lead_searches;
DROP POLICY IF EXISTS "Workspace isolation for searches" ON public.lead_searches;
DROP POLICY IF EXISTS "Workspace isolation for lead_searches" ON public.lead_searches;
CREATE POLICY "Tenant isolation for lead_searches" ON public.lead_searches
  FOR ALL
  USING (public.user_has_workspace_access(workspace_id))
  WITH CHECK (public.user_has_workspace_access(workspace_id));

-- Google Tokens (Strict User-Level OAuth Token Isolation)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'google_tokens') THEN
        ALTER TABLE public.google_tokens ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "User isolation for google_tokens" ON public.google_tokens;
        DROP POLICY IF EXISTS "Tenant isolation for google_tokens" ON public.google_tokens;
        DROP POLICY IF EXISTS "Workspace isolation for google_tokens" ON public.google_tokens;
        CREATE POLICY "User isolation for google_tokens" ON public.google_tokens
          FOR ALL
          USING (user_id IS NOT NULL AND user_id::text = auth.uid()::text)
          WITH CHECK (user_id IS NOT NULL AND user_id::text = auth.uid()::text);
    END IF;
END $$;

COMMIT;

-- Refresh PostgREST schema cache
NOTIFY pgrst, 'reload schema';
