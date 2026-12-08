import { PlanLimits, PlanTierConfig, PlanTierId } from '../types';

export const PLAN_CATALOG: Record<PlanTierId, PlanTierConfig> = {
  starter: {
    id: 'starter',
    name: 'Starter',
    tagline: 'For solo founders and small outreach teams',
    limits: {
      maxWorkspaces: 1,
      maxClients: 3,
      maxTeamMembers: 2,
      maxLeadsPerSearch: 25,
      monthlySearchLimit: 40,
      monthlyExportLimit: 25
    }
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    tagline: 'For active sales teams and boutique agencies',
    limits: {
      maxWorkspaces: 3,
      maxClients: 15,
      maxTeamMembers: 10,
      maxLeadsPerSearch: 50,
      monthlySearchLimit: 250,
      monthlyExportLimit: 150
    }
  },
  agency: {
    id: 'agency',
    name: 'Agency',
    tagline: 'Multi-client B2B lead operations at scale',
    limits: {
      maxWorkspaces: 10,
      maxClients: 100,
      maxTeamMembers: 35,
      maxLeadsPerSearch: 150,
      monthlySearchLimit: 1500,
      monthlyExportLimit: 1000
    }
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'Custom dedicated quotas and unlimited workspaces',
    limits: {
      maxWorkspaces: -1, // -1 denotes unlimited
      maxClients: -1,
      maxTeamMembers: -1,
      maxLeadsPerSearch: 500,
      monthlySearchLimit: -1,
      monthlyExportLimit: -1
    }
  }
};

export function resolveConfiguredPlanTier(rawTier?: string | null): PlanTierId {
  const normalized = (rawTier || process.env.DEFAULT_SAAS_PLAN || 'agency').trim().toLowerCase();
  if (normalized === 'starter' || normalized === 'growth' || normalized === 'agency' || normalized === 'enterprise') {
    return normalized;
  }
  return 'agency';
}

export function isUsageLimitEnforcementEnabled(): boolean {
  return String(process.env.ENFORCE_USAGE_LIMITS || 'false').trim().toLowerCase() === 'true';
}

export function getPlanLimits(tier: PlanTierId, customOverrides?: Partial<PlanLimits>): PlanLimits {
  const base = PLAN_CATALOG[tier]?.limits || PLAN_CATALOG.agency.limits;
  if (!customOverrides) return { ...base };
  return {
    maxWorkspaces: customOverrides.maxWorkspaces ?? base.maxWorkspaces,
    maxClients: customOverrides.maxClients ?? base.maxClients,
    maxTeamMembers: customOverrides.maxTeamMembers ?? base.maxTeamMembers,
    maxLeadsPerSearch: customOverrides.maxLeadsPerSearch ?? base.maxLeadsPerSearch,
    monthlySearchLimit: customOverrides.monthlySearchLimit ?? base.monthlySearchLimit,
    monthlyExportLimit: customOverrides.monthlyExportLimit ?? base.monthlyExportLimit
  };
}

export function formatQuotaRatio(used: number, limit: number): {
  percent: number;
  unlimited: boolean;
  exceeded: boolean;
} {
  if (limit < 0) {
    return { percent: 0, unlimited: true, exceeded: false };
  }
  if (limit === 0) {
    return { percent: 100, unlimited: false, exceeded: used > 0 };
  }
  const percent = Math.min(100, Math.round((used / limit) * 100));
  return {
    percent,
    unlimited: false,
    exceeded: used >= limit
  };
}
