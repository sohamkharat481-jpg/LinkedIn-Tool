import type { SupabaseClient } from '@supabase/supabase-js';
import { PlanLimits, PlanTierId, SupportConfig, WorkspacePlanUsage, WorkspacePreferences } from '../types';
import {
  PLAN_CATALOG,
  getPlanLimits,
  isUsageLimitEnforcementEnabled,
  resolveConfiguredPlanTier
} from '../shared/planConfig';
import { dbService } from '../services/storage';

// In-memory cache + persistent Supabase integration for workspace preferences & plan overrides
const workspacePreferencesStore = new Map<string, WorkspacePreferences>();
const workspacePlanOverrideStore = new Map<string, { tier: PlanTierId; customLimits?: Partial<PlanLimits> }>();

export function getWorkspacePreferencesMemory(workspaceId: string): WorkspacePreferences {
  return workspacePreferencesStore.get(workspaceId) || {};
}

export function setWorkspacePreferencesMemory(
  workspaceId: string,
  updates: Partial<WorkspacePreferences>
): WorkspacePreferences {
  const existing = workspacePreferencesStore.get(workspaceId) || {};
  const merged: WorkspacePreferences = {
    ...existing,
    ...updates,
    onboardingUpdatedAt: new Date().toISOString()
  };
  workspacePreferencesStore.set(workspaceId, merged);
  return merged;
}

export async function loadWorkspacePreferencesFromDb(
  workspaceId: string,
  dbClient: SupabaseClient | null
): Promise<WorkspacePreferences> {
  const mem = workspacePreferencesStore.get(workspaceId) || {};
  if (!dbClient) return mem;

  try {
    const { data, error } = await dbClient
      .from('workspaces')
      .select('preferences, agency_name, industry')
      .eq('id', workspaceId)
      .maybeSingle();

    if (!error && data) {
      const dbPrefs = (typeof data.preferences === 'object' && data.preferences !== null) ? data.preferences : {};
      const resolved: WorkspacePreferences = {
        ...mem,
        ...dbPrefs,
        agencyName: data.agency_name || dbPrefs.agencyName || mem.agencyName,
        industry: data.industry || dbPrefs.industry || mem.industry
      };
      workspacePreferencesStore.set(workspaceId, resolved);
      return resolved;
    }
  } catch {}

  return mem;
}

export async function saveWorkspacePreferencesToDb(
  workspaceId: string,
  updates: Partial<WorkspacePreferences>,
  dbClient: SupabaseClient | null
): Promise<WorkspacePreferences> {
  const merged = setWorkspacePreferencesMemory(workspaceId, updates);
  if (!dbClient) return merged;

  try {
    const updatePayload: Record<string, any> = {
      preferences: merged,
      updated_at: new Date().toISOString()
    };
    if (merged.agencyName !== undefined) updatePayload.agency_name = merged.agencyName;
    if (merged.industry !== undefined) updatePayload.industry = merged.industry;

    await dbClient.from('workspaces').update(updatePayload).eq('id', workspaceId);
  } catch (err) {
    console.warn('[DB Persistence Warning] Failed to persist workspace preferences to Supabase:', err);
  }

  return merged;
}

export function setWorkspacePlanConfig(
  workspaceId: string,
  tier: PlanTierId,
  customLimits?: Partial<PlanLimits>
): { tier: PlanTierId; customLimits?: Partial<PlanLimits> } {
  const entry = { tier, customLimits };
  workspacePlanOverrideStore.set(workspaceId, entry);
  return entry;
}

export function getWorkspacePlanConfig(workspaceId: string): {
  tier: PlanTierId;
  customLimits?: Partial<PlanLimits>;
} {
  const override = workspacePlanOverrideStore.get(workspaceId);
  if (override) return override;
  return { tier: resolveConfiguredPlanTier() };
}

export async function loadWorkspacePlanFromDb(
  workspaceId: string,
  dbClient: SupabaseClient | null
): Promise<{ tier: PlanTierId; customLimits?: Partial<PlanLimits> }> {
  const mem = getWorkspacePlanConfig(workspaceId);
  if (!dbClient) return mem;

  try {
    const { data, error } = await dbClient
      .from('workspaces')
      .select('plan_tier, custom_limits')
      .eq('id', workspaceId)
      .maybeSingle();

    if (!error && data && data.plan_tier) {
      const tier = (String(data.plan_tier).toLowerCase() as PlanTierId) || mem.tier;
      const customLimits = (typeof data.custom_limits === 'object' && data.custom_limits !== null) ? data.custom_limits : mem.customLimits;
      const entry = { tier, customLimits };
      workspacePlanOverrideStore.set(workspaceId, entry);
      return entry;
    }
  } catch {}

  return mem;
}

export async function saveWorkspacePlanToDb(
  workspaceId: string,
  tier: PlanTierId,
  customLimits?: Partial<PlanLimits>,
  dbClient: SupabaseClient | null = null
): Promise<{ tier: PlanTierId; customLimits?: Partial<PlanLimits> }> {
  const entry = setWorkspacePlanConfig(workspaceId, tier, customLimits);
  if (!dbClient) return entry;

  try {
    await dbClient
      .from('workspaces')
      .update({
        plan_tier: tier,
        custom_limits: customLimits || {},
        updated_at: new Date().toISOString()
      })
      .eq('id', workspaceId);
  } catch (err) {
    console.warn('[DB Persistence Warning] Failed to persist workspace plan to Supabase:', err);
  }

  return entry;
}

export function getConfigurableSupportInfo(): SupportConfig {
  return {
    supportEmail: (process.env.SUPPORT_CONTACT_EMAIL || '').trim(),
    supportPortalUrl: (process.env.SUPPORT_CONTACT_URL || '').trim(),
    documentationUrl: (process.env.SUPPORT_DOCS_URL || '').trim(),
    supportHours: (process.env.SUPPORT_HOURS || 'Monday–Friday, 9:00 AM – 6:00 PM').trim(),
    organizationName: (process.env.SUPPORT_ORG_NAME || 'LinkedIn Lead Finder Support').trim()
  };
}

export async function getWorkspacePlanUsageSummary(
  workspaceId: string,
  organizationId: string | undefined,
  dbClient: SupabaseClient | null
): Promise<WorkspacePlanUsage> {
  const planCfg = await loadWorkspacePlanFromDb(workspaceId, dbClient);
  const limits = getPlanLimits(planCfg.tier, planCfg.customLimits);
  const tierConfig = PLAN_CATALOG[planCfg.tier] || PLAN_CATALOG.agency;
  const monthStartIso = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();

  let workspacesCount = 1;
  let clientsCount = 0;
  let teamMembersCount = 1;
  let savedLeadsCount = 0;
  let searchesThisMonth = 0;
  let exportsThisMonth = 0;

  if (dbClient) {
    try {
      const [
        clientsRes,
        leadsRes,
        searchesRes,
        exportsRes,
        membersRes
      ] = await Promise.allSettled([
        dbClient.from('clients').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId),
        dbClient.from('client_leads').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId),
        dbClient
          .from('lead_searches')
          .select('id', { count: 'exact', head: true })
          .eq('workspace_id', workspaceId)
          .gte('created_at', monthStartIso),
        dbClient
          .from('export_history')
          .select('id', { count: 'exact', head: true })
          .eq('workspace_id', workspaceId)
          .gte('created_at', monthStartIso),
        organizationId
          ? dbClient.from('team_members').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
          : Promise.resolve({ count: 1 } as any)
      ]);

      if (clientsRes.status === 'fulfilled' && typeof clientsRes.value?.count === 'number') {
        clientsCount = clientsRes.value.count;
      }
      if (leadsRes.status === 'fulfilled' && typeof leadsRes.value?.count === 'number') {
        savedLeadsCount = leadsRes.value.count;
      }
      if (searchesRes.status === 'fulfilled' && typeof searchesRes.value?.count === 'number') {
        searchesThisMonth = searchesRes.value.count;
      }
      if (exportsRes.status === 'fulfilled' && typeof exportsRes.value?.count === 'number') {
        exportsThisMonth = exportsRes.value.count;
      }
      if (membersRes.status === 'fulfilled' && typeof membersRes.value?.count === 'number') {
        teamMembersCount = Math.max(1, membersRes.value.count);
      }
    } catch {
      // Fall back to safe counts below
    }
  } else {
    workspacesCount = Math.max(1, dbService.getWorkspaces().length);
    clientsCount = dbService.getClients(workspaceId).length;
    savedLeadsCount = dbService.getAllLeads(workspaceId).length;
    searchesThisMonth = dbService
      .getSearches(workspaceId)
      .filter((s) => (s.searchDate || '') >= monthStartIso).length;
    exportsThisMonth = dbService
      .getExportHistory(workspaceId)
      .filter((e) => (e.createdAt || '') >= monthStartIso).length;
  }

  return {
    workspaceId,
    tier: planCfg.tier,
    tierName: tierConfig.name,
    limits,
    enforcementEnabled: isUsageLimitEnforcementEnabled(),
    usage: {
      workspacesCount,
      clientsCount,
      teamMembersCount,
      savedLeadsCount,
      searchesThisMonth,
      exportsThisMonth
    }
  };
}

export async function checkQuotaBeforeAction(
  action: 'create_client' | 'run_search' | 'create_export',
  workspaceId: string,
  organizationId: string | undefined,
  dbClient: SupabaseClient | null
): Promise<{ allowed: boolean; reason?: string; usage?: WorkspacePlanUsage }> {
  const usage = await getWorkspacePlanUsageSummary(workspaceId, organizationId, dbClient);
  if (!usage.enforcementEnabled) {
    return { allowed: true, usage };
  }

  if (action === 'create_client' && usage.limits.maxClients >= 0 && usage.usage.clientsCount >= usage.limits.maxClients) {
    return {
      allowed: false,
      reason: `Client limit reached (${usage.usage.clientsCount}/${usage.limits.maxClients} on the ${usage.tierName} plan).`,
      usage
    };
  }
  if (action === 'run_search' && usage.limits.monthlySearchLimit >= 0 && usage.usage.searchesThisMonth >= usage.limits.monthlySearchLimit) {
    return {
      allowed: false,
      reason: `Monthly search quota reached (${usage.usage.searchesThisMonth}/${usage.limits.monthlySearchLimit} searches on the ${usage.tierName} plan).`,
      usage
    };
  }
  if (action === 'create_export' && usage.limits.monthlyExportLimit >= 0 && usage.usage.exportsThisMonth >= usage.limits.monthlyExportLimit) {
    return {
      allowed: false,
      reason: `Monthly export quota reached (${usage.usage.exportsThisMonth}/${usage.limits.monthlyExportLimit} exports on the ${usage.tierName} plan).`,
      usage
    };
  }

  return { allowed: true, usage };
}
