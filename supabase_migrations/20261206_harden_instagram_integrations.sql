-- Migration: 20261206_harden_instagram_integrations.sql
-- Description: Non-destructive, idempotent schema creation & hardening for persistent encrypted Instagram credentials.
-- Safe to run on production only AFTER taking a verified pg_dump backup and explicit user confirmation.

BEGIN;

-- 1. Create table if missing (idempotent)
CREATE TABLE IF NOT EXISTS public.instagram_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  organization_id UUID,
  instagram_user_id TEXT NOT NULL,
  instagram_username TEXT,
  encrypted_access_token TEXT NOT NULL,
  token_expires_at TIMESTAMPTZ,
  connection_status TEXT NOT NULL DEFAULT 'Connected' CHECK (connection_status IN ('Connected', 'Expired', 'Error', 'Revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT unique_workspace_instagram_client UNIQUE (workspace_id, client_id)
);

-- 2. Idempotently ensure required columns exist if table was created earlier without them
ALTER TABLE public.instagram_integrations
  ADD COLUMN IF NOT EXISTS organization_id UUID,
  ADD COLUMN IF NOT EXISTS instagram_username TEXT,
  ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS connection_status TEXT DEFAULT 'Connected',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 3. Idempotently ensure canonical unique constraint on (workspace_id, client_id) and status check exist
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.instagram_integrations'::regclass
      AND contype IN ('u', 'p')
      AND (
        conname = 'unique_workspace_instagram_client'
        OR (
          SELECT ARRAY_AGG(att.attname::text ORDER BY att.attname::text)
          FROM unnest(conkey) AS cols(attnum)
          JOIN pg_attribute att ON att.attrelid = conrelid AND att.attnum = cols.attnum
        ) = ARRAY['client_id', 'workspace_id']
      )
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.instagram_integrations
      GROUP BY workspace_id, client_id
      HAVING COUNT(*) > 1
    ) THEN
      ALTER TABLE public.instagram_integrations
        ADD CONSTRAINT unique_workspace_instagram_client UNIQUE (workspace_id, client_id);
    ELSE
      RAISE NOTICE 'Duplicate (workspace_id, client_id) rows detected in instagram_integrations; resolve duplicates before adding unique_workspace_instagram_client.';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.instagram_integrations'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%connection_status%'
  ) THEN
    ALTER TABLE public.instagram_integrations
      ADD CONSTRAINT instagram_integrations_connection_status_check
      CHECK (connection_status IN ('Connected', 'Expired', 'Error', 'Revoked'));
  END IF;
END $$;

-- 4. Indexes
CREATE INDEX IF NOT EXISTS idx_instagram_integrations_workspace ON public.instagram_integrations(workspace_id);
CREATE INDEX IF NOT EXISTS idx_instagram_integrations_client ON public.instagram_integrations(client_id);
CREATE INDEX IF NOT EXISTS idx_instagram_integrations_org ON public.instagram_integrations(organization_id);

-- 5. Ensure non-recursive SECURITY DEFINER workspace access helper exists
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

-- 6. Strict RLS (USING + WITH CHECK) enforcing workspace ownership and matching client ownership
ALTER TABLE public.instagram_integrations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Workspace isolation for instagram_integrations" ON public.instagram_integrations;
DROP POLICY IF EXISTS "Tenant isolation for instagram_integrations" ON public.instagram_integrations;

CREATE POLICY "Tenant isolation for instagram_integrations" ON public.instagram_integrations
  FOR ALL
  USING (
    public.user_has_workspace_access(workspace_id)
    AND EXISTS (
      SELECT 1
      FROM public.clients c
      WHERE c.id = instagram_integrations.client_id
        AND c.workspace_id = instagram_integrations.workspace_id
    )
  )
  WITH CHECK (
    public.user_has_workspace_access(workspace_id)
    AND EXISTS (
      SELECT 1
      FROM public.clients c
      WHERE c.id = instagram_integrations.client_id
        AND c.workspace_id = instagram_integrations.workspace_id
    )
  );

-- 7. Least-privilege column grants (encrypted_access_token is NEVER exposed to anon or authenticated roles)
REVOKE ALL ON public.instagram_integrations FROM anon;
REVOKE ALL ON public.instagram_integrations FROM authenticated;
GRANT SELECT (
  id,
  workspace_id,
  client_id,
  organization_id,
  instagram_user_id,
  instagram_username,
  connection_status,
  token_expires_at,
  created_at,
  updated_at
) ON public.instagram_integrations TO authenticated;

GRANT ALL ON public.instagram_integrations TO service_role;

COMMIT;

-- Refresh PostgREST schema cache so /instagram_integrations is immediately visible
NOTIFY pgrst, 'reload schema';
