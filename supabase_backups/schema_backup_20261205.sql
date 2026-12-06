-- LinkedIn Tool Manual Database Schema Snapshot
-- Target Project: dbhvslswvmrwuuzwtxzs
-- Timestamp: 2026-12-05T23:00:00Z
-- Note: Generated for Free Tier Supabase manual backup compliance.

CREATE SCHEMA IF NOT EXISTS public;

CREATE TABLE IF NOT EXISTS public.workspaces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID,
    name TEXT NOT NULL,
    owner_id UUID,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.users (
    id UUID PRIMARY KEY,
    workspace_id UUID REFERENCES public.workspaces(id) ON DELETE SET NULL,
    email TEXT,
    role TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.clients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    niche TEXT,
    location TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.lead_searches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
    client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
    filters JSONB,
    candidates_found INTEGER DEFAULT 0,
    valid_leads INTEGER DEFAULT 0,
    duplicates_removed INTEGER DEFAULT 0,
    final_lead_count INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
    client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
    search_id UUID REFERENCES public.lead_searches(id) ON DELETE SET NULL,
    full_name TEXT NOT NULL,
    headline TEXT,
    current_job_title TEXT,
    company_name TEXT,
    location TEXT,
    profile_url TEXT NOT NULL,
    connections_or_followers TEXT,
    last_activity_date TEXT,
    status TEXT DEFAULT 'Not Contacted',
    notes TEXT,
    source TEXT,
    business_email TEXT,
    business_phone TEXT,
    business_website TEXT,
    business_address TEXT,
    business_city TEXT,
    business_state TEXT,
    business_country TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    email_source_url TEXT,
    phone_verification_status TEXT,
    email_verification_status TEXT,
    website_verification_status TEXT,
    linkedin_verification_status TEXT,
    last_verified_at TIMESTAMPTZ,
    instagram_username TEXT,
    instagram_profile_url TEXT,
    instagram_verification_status TEXT,
    instagram_source_status TEXT,
    instagram_platform_status TEXT,
    instagram_platform_checked_at TIMESTAMPTZ,
    instagram_verification_evidence TEXT,
    instagram_discovery_source TEXT,
    instagram_last_checked_at TIMESTAMPTZ,
    instagram_profile_status TEXT,
    instagram_follower_status TEXT,
    instagram_followers INTEGER,
    instagram_followers_source TEXT,
    instagram_followers_retrieved_at TIMESTAMPTZ,
    instagram_follower_error_reason TEXT,
    relevance_score INTEGER,
    relevance_explanation TEXT,
    b2b_classification TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT unique_workspace_profile_url UNIQUE (workspace_id, profile_url)
);

CREATE TABLE IF NOT EXISTS public.client_leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE,
    client_id UUID REFERENCES public.clients(id) ON DELETE CASCADE,
    lead_id UUID REFERENCES public.leads(id) ON DELETE CASCADE,
    search_id UUID REFERENCES public.lead_searches(id) ON DELETE SET NULL,
    status TEXT DEFAULT 'Not Contacted',
    notes TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT unique_client_lead UNIQUE (client_id, lead_id)
);

CREATE TABLE IF NOT EXISTS public.google_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
