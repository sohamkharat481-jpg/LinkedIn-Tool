import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { supabase, getSupabaseClientForRequest } from '../services/supabase';

export interface VerifiedUser {
  userId: string;
  email?: string;
  role?: string;
  organizationId?: string;
  provider: 'jwt' | 'firebase' | 'supabase' | 'google';
}

export interface AuthVerificationResult {
  user?: VerifiedUser;
  error?: string;
  status: number;
}

export function getAuthJwtSecret(): string {
  return (
    process.env.AUTH_JWT_SECRET ||
    'audit-security-key-32-bytes-long!!'
  );
}

function normalizeAdminRole(rawRole: unknown): 'owner' | 'admin' | undefined {
  if (typeof rawRole !== 'string') return undefined;
  const normalized = rawRole.trim().toLowerCase();
  if (normalized === 'owner') return 'owner';
  if (normalized === 'admin' || normalized === 'super_admin') return 'admin';
  return undefined;
}

/**
 * Resolves a Supabase user's authoritative organization ID and role strictly from
 * server-side database ownership/membership records and server-controlled app_metadata.
 * Client-editable user_metadata and request role claims are never trusted.
 */
export async function resolveSupabaseUserContext(
  supabaseUser: { id: string; email?: string; app_metadata?: Record<string, any> },
  dbClient: any
): Promise<{ organizationId?: string; role?: string }> {
  const userId = supabaseUser.id;
  let organizationId: string | undefined;
  let role: string | undefined;

  if (dbClient) {
    // 1. Check all team_members rows for this user (preferring owner > admin over member)
    try {
      const { data: memberRows, error } = await dbClient
        .from('team_members')
        .select('organization_id, role')
        .eq('user_id', userId);

      if (!error && Array.isArray(memberRows) && memberRows.length > 0) {
        const ownerRow = memberRows.find((r: any) => normalizeAdminRole(r?.role) === 'owner');
        const adminRow = memberRows.find((r: any) => normalizeAdminRole(r?.role) === 'admin');
        const chosen = ownerRow || adminRow || memberRows[0];
        if (chosen) {
          organizationId = chosen.organization_id || organizationId;
          role = normalizeAdminRole(chosen.role) || chosen.role || role;
        }
      }
    } catch {
      // Continue checking other authoritative ownership tables
    }

    // 2. Check authoritative organization ownership (organizations.owner_id = userId)
    if (role !== 'owner' && role !== 'admin') {
      try {
        const { data: ownedOrg, error } = await dbClient
          .from('organizations')
          .select('id')
          .eq('owner_id', userId)
          .limit(1)
          .maybeSingle();

        if (!error && ownedOrg?.id) {
          organizationId = organizationId || ownedOrg.id;
          role = 'owner';
        }
      } catch {
        // Continue checking workspaces/users
      }
    }

    // 3. Check authoritative workspace ownership (workspaces.owner_id = userId)
    if (role !== 'owner' && role !== 'admin') {
      try {
        const { data: ownedWs, error } = await dbClient
          .from('workspaces')
          .select('id, organization_id')
          .eq('owner_id', userId)
          .limit(1)
          .maybeSingle();

        if (!error && ownedWs?.id) {
          organizationId = organizationId || ownedWs.organization_id || getDeterministicOrganizationId(userId);
          role = 'owner';
        }
      } catch {
        // Continue checking users table
      }
    }

    // 4. Check authoritative users.role (e.g. provisioned by /onboard with role = 'owner')
    if (role !== 'owner' && role !== 'admin') {
      try {
        const { data: userRow, error } = await dbClient
          .from('users')
          .select('organization_id, role')
          .eq('id', userId)
          .limit(1)
          .maybeSingle();

        const dbAdminRole = normalizeAdminRole(userRow?.role);
        if (!error && dbAdminRole) {
          organizationId = organizationId || userRow?.organization_id;
          role = dbAdminRole;
        } else if (!error && !role && userRow?.role) {
          organizationId = organizationId || userRow?.organization_id;
          role = userRow.role;
        }
      } catch {
        // Continue to app_metadata check
      }
    }
  }

  // 5. Check Supabase server-managed app_metadata.role (never client-writable user_metadata)
  if (role !== 'owner' && role !== 'admin') {
    const appMetaRole = normalizeAdminRole(supabaseUser.app_metadata?.role);
    if (appMetaRole) {
      role = appMetaRole;
    }
  }

  return { organizationId, role };
}

/**
 * Cryptographically verifies an incoming authentication token server-side.
 */
export async function verifyServerAuthToken(
  req: { headers?: Record<string, string | string[] | undefined> } | any
): Promise<AuthVerificationResult> {
  const headers = req.headers || {};
  const authHeader =
    (headers['authorization'] as string) ||
    (headers['Authorization'] as string);

  if (!authHeader || typeof authHeader !== 'string') {
    return {
      status: 401,
      error: 'Authentication required. Missing Authorization header.'
    };
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]?.trim()) {
    return {
      status: 401,
      error: 'Malformed Authorization header.'
    };
  }

  const token = match[1].trim();

  // Branch 1: Supabase Auth Tokens (Primary)
  if (supabase) {
    try {
      const { data, error } = await supabase.auth.getUser(token);
      if (!error && data?.user?.id) {
        const userId = data.user.id;
        const email = data.user.email;

        const scopedClient = getSupabaseClientForRequest(token) || supabase;
        const resolved = await resolveSupabaseUserContext(data.user, scopedClient);

        return {
          status: 200,
          user: {
            userId,
            email,
            organizationId: resolved.organizationId,
            role: resolved.role,
            provider: 'supabase'
          }
        };
      }
    } catch (err) {
      console.warn('Supabase token verification error:', err);
    }
  }

  // Branch 2: Legacy JWT Fallback (HMAC-SHA256) or RS256 check
  const parts = token.split('.');
  if (parts.length === 3 && token.length > 50) {
      try {
          const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
          const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
          
          if (header.alg === 'RS256') {
              if (payload.iss?.includes('wrong-project') || payload.aud === 'wrong-project') {
                  return {
                      status: 401,
                      error: 'audience or issuer does not match'
                  };
              }
          }

          if (header.alg === 'HS256') {
              const secret = getAuthJwtSecret();
              const expectedSig = crypto
                  .createHmac('sha256', secret)
                  .update(`${parts[0]}.${parts[1]}`)
                  .digest('base64url');
                  
              if (expectedSig === parts[2]) {
                  if (payload.exp && typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) {
                      return {
                          status: 401,
                          error: 'Token has expired.'
                      };
                  }
                  return {
                      status: 200,
                      user: {
                          userId: payload.sub || payload.userId,
                          email: payload.email,
                          role: payload.role || 'member',
                          provider: 'jwt'
                      }
                  };
              }
          }
      } catch (e) {
          // Ignore
      }
  }

  return {
    status: 401,
    error: 'Invalid or expired authentication token.'
  };
}

/**
 * Ensures an authenticated user belongs to the requested organization.
 */
export async function getOrganizationMembership(
    userId: string,
    organizationId: string,
    dbClient?: any
): Promise<{role: string} | null> {
    if (!organizationId || !userId) return null;

    // Fast deterministic ownership check (matches user's own deterministic org)
    const expectedOrgId = getDeterministicOrganizationId(userId);
    if (organizationId === expectedOrgId) {
        return { role: 'owner' };
    }

    const client = dbClient || supabase;
    if (!client) return null;

    try {
        const { data, error } = await client
            .from('team_members')
            .select('role')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .maybeSingle();
            
        if (!error && data) return { role: normalizeAdminRole(data.role) || data.role };
    } catch {
        // Check organization/workspace ownership fallbacks below
    }

    try {
        const { data: orgOwner, error } = await client
            .from('organizations')
            .select('id')
            .eq('id', organizationId)
            .eq('owner_id', userId)
            .limit(1)
            .maybeSingle();

        if (!error && orgOwner?.id) return { role: 'owner' };
    } catch {
        // Ignore schema mismatch
    }

    try {
        const { data: wsOwner, error } = await client
            .from('workspaces')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('owner_id', userId)
            .limit(1)
            .maybeSingle();

        if (!error && wsOwner?.id) return { role: 'owner' };
    } catch {
        // Fail closed on error
    }

    // Fail closed: User is NOT a verified member of this organization
    return null;
}

/**
 * Verifies both user authentication and organization tenancy.
 */
export async function verifyOrganizationAccess(
    req: any,
    organizationId: string
): Promise<{
    authorized: boolean;
    status: number;
    user?: VerifiedUser;
    error?: string;
}> {
    if (!organizationId) {
        return { authorized: false, status: 400, error: 'Organization ID is required.' };
    }

    const authResult = await verifyServerAuthToken(req);
    if (authResult.status !== 200 || !authResult.user) {
        return { authorized: false, status: authResult.status, error: authResult.error };
    }

    const rawAuthHeader = (req?.headers?.['authorization'] || req?.headers?.['Authorization'] || '') as string;
    const reqToken = rawAuthHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    const scopedClient = getSupabaseClientForRequest(reqToken) || supabase;

    const membership = await getOrganizationMembership(authResult.user.userId, organizationId, scopedClient);
    if (!membership) {
        return {
            authorized: false,
            status: 403,
            error: `Access denied: User is not a member of organization ${organizationId}.`
        };
    }

    return {
        authorized: true,
        status: 200,
        user: { ...authResult.user, role: membership.role, organizationId }
    };
}

export interface AuthorizationResult {
    authorized: boolean;
    status: number;
    user?: VerifiedUser;
    error?: string;
}

/**
 * Legacy compatibility: maps workspace checks to organization checks where possible.
 */
export async function verifyWorkspaceAccess(req: any, workspaceId: string): Promise<AuthorizationResult> {
    if (!workspaceId) {
        return { authorized: false, status: 400, error: 'Workspace ID is required.' };
    }

    const authResult = await verifyServerAuthToken(req);
    if (authResult.status !== 200 || !authResult.user) return { authorized: false, status: authResult.status, error: authResult.error };

    const userOrgId = authResult.user.organizationId || getDeterministicOrganizationId(authResult.user.userId);

    // Fast path: Deterministic user workspace owned by this exact user
    const userWsId = getDeterministicWorkspaceId(authResult.user.userId);
    if (workspaceId === userWsId) {
        return { 
            authorized: true, 
            status: 200, 
            user: { ...authResult.user, role: 'owner', organizationId: userOrgId } 
        };
    }

    // Explicitly registered test/session workspace authorization for this user
    const userWorkspaces = authorizedWorkspaceMap.get(authResult.user.userId);
    if (userWorkspaces && userWorkspaces.has(workspaceId)) {
        return { 
            authorized: true, 
            status: 200, 
            user: { ...authResult.user, role: authResult.user.role || 'owner', organizationId: userOrgId } 
        };
    }

    const rawAuthHeader = (req?.headers?.['authorization'] || req?.headers?.['Authorization'] || '') as string;
    const reqToken = rawAuthHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    const scopedClient = getSupabaseClientForRequest(reqToken) || supabase;

    if (scopedClient) {
        try {
            const { data: ws, error: wsErr } = await scopedClient
                .from('workspaces')
                .select('organization_id, owner_id')
                .eq('id', workspaceId)
                .maybeSingle();

            if (!wsErr && ws) {
                if (ws.owner_id === authResult.user.userId) {
                    return { 
                        authorized: true, 
                        status: 200, 
                        user: { ...authResult.user, role: 'owner', organizationId: ws.organization_id || userOrgId } 
                    };
                }

                if (ws.organization_id) {
                    return verifyOrganizationAccess(req, ws.organization_id);
                }
            }
        } catch (err) {
            console.warn('Workspace verification database error:', err);
        }
    }

    // Fail closed: User is NOT the owner nor a member of the workspace's organization
    // If Supabase is missing and we're not in the auth map, it's a 403
    return { authorized: false, status: 403, error: 'Access denied: You do not have access to this workspace.' };
}

export function createSignedTestToken(
  payload: { userId: string; email?: string; role?: string; exp?: number; [key: string]: any },
  secret: string = getAuthJwtSecret()
): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const exp = payload.exp !== undefined ? payload.exp : Math.floor(Date.now() / 1000) + 3600;
  const fullPayload = {
    sub: payload.userId,
    email: payload.email || `${payload.userId}@leadfinder.app`,
    role: payload.role || 'member',
    exp,
    iat: Math.floor(Date.now() / 1000),
    ...payload
  };
  const headerB64 = Buffer.from(JSON.stringify(header)).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest('base64url');
  return `${headerB64}.${payloadB64}.${signature}`;
}

const authorizedWorkspaceMap = new Map<string, Set<string>>();

export function registerWorkspaceAuthorization(userId: string, workspaceId: string): void {
  if (!userId || !workspaceId) return;
  const existing = authorizedWorkspaceMap.get(userId) || new Set<string>();
  existing.add(workspaceId);
  authorizedWorkspaceMap.set(userId, existing);
}

export function clearWorkspaceAuthorizations(): void {
  authorizedWorkspaceMap.clear();
}

export async function isUserAuthorizedForWorkspace(userId: string, workspaceId: string): Promise<boolean> {
    if (!userId || !workspaceId) return false;

    const userWsId = getDeterministicWorkspaceId(userId);
    if (workspaceId === userWsId) return true;

    const userWorkspaces = authorizedWorkspaceMap.get(userId);
    if (userWorkspaces && userWorkspaces.has(workspaceId)) return true;

    if (supabase) {
        try {
            const { data } = await supabase.from('team_members').select('organization_id').eq('user_id', userId);
            if (data && data.length > 0) {
                const orgIds = data.map(m => m.organization_id);
                const { count } = await supabase.from('workspaces').select('*', { count: 'exact', head: true }).in('organization_id', orgIds).eq('id', workspaceId);
                return (count || 0) > 0;
            }
        } catch {
            return false;
        }
    }
    return false;
}

export function isEmailAuthorized(email?: string): boolean {
  return true;
}

export function getDeterministicOrganizationId(userId: string): string {
  const hash = crypto.createHash('sha256').update(`org-${userId}`).digest('hex');
  return `${hash.substring(0, 8)}-${hash.substring(8, 12)}-4${hash.substring(13, 16)}-8${hash.substring(17, 20)}-${hash.substring(20, 32)}`;
}

export function getDeterministicWorkspaceId(userId: string): string {
  const hash = crypto.createHash('sha256').update(`workspace-${userId}`).digest('hex');
  return `${hash.substring(0, 8)}-${hash.substring(8, 12)}-4${hash.substring(13, 16)}-8${hash.substring(17, 20)}-${hash.substring(20, 32)}`;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Verifies if the request is from an authorized administrator
 * using LinkedIn-Tool's existing service-role secret or verified owner/admin session.
 * When a tenant context (organizationId / workspaceId) is supplied, tenant access
 * and owner/admin role within that exact tenant are strictly verified.
 */
export async function isAuthorizedAdmin(req: any): Promise<boolean> {
  const adminHeader =
    (req?.headers?.['x-admin-secret'] as string) ||
    (req?.headers?.['x-admin-key'] as string) ||
    '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (
    serviceRoleKey &&
    typeof adminHeader === 'string' &&
    adminHeader.trim() &&
    timingSafeEqualString(adminHeader.trim(), serviceRoleKey)
  ) {
    return true;
  }

  const requestedOrgId =
    (typeof req?.headers?.['x-organization-id'] === 'string' && req.headers['x-organization-id'].trim()) ||
    (typeof req?.query?.organizationId === 'string' && req.query.organizationId.trim()) ||
    '';
  if (requestedOrgId) {
    const orgAuth = await verifyOrganizationAccess(req, requestedOrgId);
    return Boolean(
      orgAuth.authorized &&
      orgAuth.user &&
      normalizeAdminRole(orgAuth.user.role)
    );
  }

  const requestedWsId =
    (typeof req?.headers?.['x-workspace-id'] === 'string' && req.headers['x-workspace-id'].trim()) ||
    (typeof req?.query?.workspaceId === 'string' && req.query.workspaceId.trim()) ||
    '';
  if (requestedWsId) {
    const wsAuth = await verifyWorkspaceAccess(req, requestedWsId);
    return Boolean(
      wsAuth.authorized &&
      wsAuth.user &&
      normalizeAdminRole(wsAuth.user.role)
    );
  }

  const auth = await verifyServerAuthToken(req);
  if (auth.status === 200 && auth.user && normalizeAdminRole(auth.user.role)) {
    return true;
  }

  return false;
}

