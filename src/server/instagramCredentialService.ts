import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAdminClient } from '../services/supabase';
import {
  decryptAccessToken,
  encryptAccessToken,
  EncryptionConfigurationError,
  getEncryptionKeyConfigurationStatus,
  TokenDecryptionError
} from './cryptoService';
import type { InstagramGraphConnectionStatus } from '../types';

export interface PersistedInstagramCredentialResolution {
  found: boolean;
  accessToken?: string;
  igBusinessAccountId?: string;
  igUsername?: string | null;
  connectionStatus?: InstagramGraphConnectionStatus;
  dbConnectionStatus?: 'Connected' | 'Expired' | 'Error' | 'Revoked';
  workspaceId?: string;
  clientId?: string;
  organizationId?: string | null;
  updatedAt?: string | null;
  tokenExpiresAt?: string | null;
  decryptionError?: string;
  errorCodeName?: 'ENCRYPTION_KEY_MISSING' | 'TOKEN_DECRYPTION_FAILED' | 'STORAGE_UNAVAILABLE';
  reason?: string;
}

export interface SaveInstagramCredentialResult {
  persisted: boolean;
  readbackVerified: boolean;
  decryptedToken: string;
  workspaceId: string;
  clientId: string;
  organizationId: string | null;
  igBusinessAccountId: string;
  igUsername: string | null;
  dbConnectionStatus: 'Connected' | 'Expired' | 'Error' | 'Revoked';
  updatedAt: string;
}

function hashSha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeSha256Equal(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function isUuidLike(val?: string | null): boolean {
  if (!val) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
}

export function mapGraphStatusToDbStatus(
  status?: InstagramGraphConnectionStatus,
  reasonHint?: 'Expired' | 'Revoked'
): 'Connected' | 'Expired' | 'Error' | 'Revoked' {
  if (status === 'Connected') return 'Connected';
  if (status === 'REAUTHORIZATION_REQUIRED') {
    return reasonHint === 'Revoked' ? 'Revoked' : 'Expired';
  }
  return 'Error';
}

export function mapDbStatusToGraphStatus(
  dbStatus?: string | null
): InstagramGraphConnectionStatus {
  if (dbStatus === 'Connected') return 'Connected';
  if (dbStatus === 'Expired' || dbStatus === 'Revoked') return 'REAUTHORIZATION_REQUIRED';
  if (dbStatus === 'Error') return 'Error';
  return 'Not Tested';
}

export class InstagramCredentialService {
  private static adminClientOverride: SupabaseClient | any | null = null;

  /**
   * Test-only hook to inject a stateful mock Supabase admin client for persistence,
   * cold-restart, and multi-instance verification tests.
   */
  public static setAdminClientOverrideForTest(client: any | null): void {
    this.adminClientOverride = client;
  }

  private static getAdminClient(): any | null {
    if (this.adminClientOverride) {
      return this.adminClientOverride;
    }
    return getSupabaseAdminClient();
  }

  private static async resolveUserPrimaryWorkspaceId(
    adminClient: any,
    userId?: string,
    organizationId?: string
  ): Promise<{ workspaceId?: string; organizationId?: string | null }> {
    if (!adminClient || !userId) return {};

    // 1. Workspaces directly owned by user
    try {
      const { data: ownedWorkspaces } = await adminClient
        .from('workspaces')
        .select('id, organization_id')
        .eq('owner_id', userId)
        .limit(5);
      if (Array.isArray(ownedWorkspaces) && ownedWorkspaces.length > 0) {
        // Prefer a workspace that already has clients
        for (const ws of ownedWorkspaces) {
          const { data: clientRow } = await adminClient
            .from('clients')
            .select('id')
            .eq('workspace_id', ws.id)
            .limit(1)
            .maybeSingle();
          if (clientRow?.id) {
            return {
              workspaceId: ws.id,
              organizationId: ws.organization_id || organizationId || null
            };
          }
        }
        return {
          workspaceId: ownedWorkspaces[0].id,
          organizationId: ownedWorkspaces[0].organization_id || organizationId || null
        };
      }
    } catch {
      // Try users table fallback
    }

    // 2. Users table workspace mapping
    try {
      const { data: userRow } = await adminClient
        .from('users')
        .select('workspace_id, organization_id')
        .eq('id', userId)
        .maybeSingle();
      if (userRow?.workspace_id) {
        return {
          workspaceId: userRow.workspace_id,
          organizationId: userRow.organization_id || organizationId || null
        };
      }
    } catch {
      // Try team_members fallback
    }

    // 3. Organization membership workspace
    const targetOrgId = organizationId;
    if (targetOrgId && isUuidLike(targetOrgId)) {
      try {
        const { data: orgWs } = await adminClient
          .from('workspaces')
          .select('id, organization_id')
          .eq('organization_id', targetOrgId)
          .limit(1)
          .maybeSingle();
        if (orgWs?.id) {
          return { workspaceId: orgWs.id, organizationId: orgWs.organization_id || targetOrgId };
        }
      } catch {
        // Ignore
      }
    }

    return {};
  }

  private static async resolveTargetWorkspaceAndClient(params: {
    adminClient: any;
    workspaceId?: string;
    organizationId?: string | null;
    clientId?: string;
    userId?: string;
  }): Promise<{
    workspaceId: string;
    clientId: string;
    organizationId: string | null;
  }> {
    const { adminClient, userId } = params;
    let workspaceId = params.workspaceId?.trim();
    let organizationId = params.organizationId?.trim() || null;
    let clientId = params.clientId?.trim();

    if (!workspaceId || !isUuidLike(workspaceId)) {
      const resolved = await this.resolveUserPrimaryWorkspaceId(
        adminClient,
        userId,
        organizationId || undefined
      );
      workspaceId = resolved.workspaceId;
      organizationId = organizationId || resolved.organizationId || null;
    }

    if (!workspaceId) {
      throw new Error(
        'Cannot persist Instagram credentials without an active workspaceId. Select or create a workspace first.'
      );
    }

    if (clientId) {
      const { data: clientRow, error: clientErr } = await adminClient
        .from('clients')
        .select('id, workspace_id, organization_id')
        .eq('id', clientId)
        .eq('workspace_id', workspaceId)
        .maybeSingle();

      if (clientErr) {
        throw new Error(`Failed to verify target client in workspace: ${clientErr.message}`);
      }
      if (!clientRow?.id) {
        throw new Error(
          'Access denied or invalid client: the specified client does not belong to the active workspace.'
        );
      }
      organizationId = organizationId || clientRow.organization_id || null;
      return { workspaceId, clientId: clientRow.id, organizationId };
    }

    // Check if workspace already has an instagram_integrations row and reuse its client_id
    try {
      const { data: existingIntegration } = await adminClient
        .from('instagram_integrations')
        .select('client_id, organization_id')
        .eq('workspace_id', workspaceId)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existingIntegration?.client_id) {
        return {
          workspaceId,
          clientId: existingIntegration.client_id,
          organizationId: organizationId || existingIntegration.organization_id || null
        };
      }
    } catch {
      // Proceed to query workspace clients directly
    }

    // Otherwise resolve the earliest existing client inside this verified workspace
    const { data: workspaceClients, error: clientsErr } = await adminClient
      .from('clients')
      .select('id, workspace_id, organization_id')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: true })
      .limit(1);

    if (clientsErr) {
      throw new Error(`Failed to resolve workspace client for persistence: ${clientsErr.message}`);
    }

    const firstClient = Array.isArray(workspaceClients) ? workspaceClients[0] : null;
    if (!firstClient?.id) {
      throw new Error(
        'No client found in the active workspace. Create or select a client before reconnecting Instagram.'
      );
    }

    return {
      workspaceId,
      clientId: firstClient.id,
      organizationId: organizationId || firstClient.organization_id || null
    };
  }

  /**
   * Encrypts, writes to Supabase (`public.instagram_integrations`), reads back from Supabase,
   * and verifies server-side decryption before returning success.
   */
  public static async saveAndVerifyInstagramToken(params: {
    accessToken: string;
    igBusinessAccountId: string;
    igUsername?: string | null;
    connectionStatus?: InstagramGraphConnectionStatus;
    reauthReason?: 'Expired' | 'Revoked';
    workspaceId?: string;
    organizationId?: string | null;
    clientId?: string;
    userId?: string;
    tokenExpiresAt?: string | null;
  }): Promise<SaveInstagramCredentialResult> {
    const adminClient = this.getAdminClient();
    if (!adminClient) {
      throw new Error(
        'SUPABASE_SERVICE_ROLE_KEY is required on the server for persistent encrypted Instagram credential storage.'
      );
    }

    const keyStatus = getEncryptionKeyConfigurationStatus();
    if (!keyStatus.configured) {
      throw new EncryptionConfigurationError(
        keyStatus.reason ||
          'INSTAGRAM_TOKEN_ENCRYPTION_KEY or ENCRYPTION_KEY is not configured.'
      );
    }

    const plainToken = params.accessToken.trim();
    const accountId = params.igBusinessAccountId.trim();
    if (!plainToken || !accountId) {
      throw new Error('Both accessToken and igBusinessAccountId are required for persistence.');
    }

    const { workspaceId, clientId, organizationId } =
      await this.resolveTargetWorkspaceAndClient({
        adminClient,
        workspaceId: params.workspaceId,
        organizationId: params.organizationId,
        clientId: params.clientId,
        userId: params.userId
      });

    const encryptedToken = encryptAccessToken(plainToken);
    const dbStatus = mapGraphStatusToDbStatus(
      params.connectionStatus || 'Connected',
      params.reauthReason
    );
    const nowIso = new Date().toISOString();

    const fullPayload: Record<string, any> = {
      workspace_id: workspaceId,
      client_id: clientId,
      instagram_user_id: accountId,
      instagram_username: params.igUsername?.trim() || null,
      encrypted_access_token: encryptedToken,
      token_expires_at: params.tokenExpiresAt || null,
      connection_status: dbStatus,
      updated_at: nowIso
    };
    if (organizationId && isUuidLike(organizationId)) {
      fullPayload.organization_id = organizationId;
    }

    let upsertResult = await adminClient
      .from('instagram_integrations')
      .upsert(fullPayload, { onConflict: 'workspace_id,client_id' })
      .select(
        'id, workspace_id, client_id, instagram_user_id, instagram_username, encrypted_access_token, connection_status, token_expires_at, updated_at'
      )
      .single();

    if (
      upsertResult.error &&
      /organization_id|schema cache|column/i.test(upsertResult.error.message || '')
    ) {
      const { organization_id: _omitted, ...fallbackPayload } = fullPayload;
      upsertResult = await adminClient
        .from('instagram_integrations')
        .upsert(fallbackPayload, { onConflict: 'workspace_id,client_id' })
        .select(
          'id, workspace_id, client_id, instagram_user_id, instagram_username, encrypted_access_token, connection_status, token_expires_at, updated_at'
        )
        .single();
    }

    if (upsertResult.error) {
      const code = upsertResult.error.code;
      if (code === '42P01' || code === 'PGRST205') {
        throw new Error(
          'Supabase table public.instagram_integrations was not found. Ensure the non-destructive migration supabase_migrations/20261016_add_instagram_integrations.sql has been applied.'
        );
      }
      throw new Error(
        `Failed to persist Instagram credentials to Supabase: ${upsertResult.error.message}`
      );
    }

    if (!upsertResult.data) {
      throw new Error('Supabase upsert returned no record for instagram_integrations.');
    }

    // Explicit separate readback verification from Supabase
    const { data: readbackRow, error: readbackErr } = await adminClient
      .from('instagram_integrations')
      .select(
        'id, workspace_id, client_id, instagram_user_id, instagram_username, encrypted_access_token, connection_status, token_expires_at, updated_at'
      )
      .eq('workspace_id', workspaceId)
      .eq('client_id', clientId)
      .maybeSingle();

    if (readbackErr) {
      throw new Error(
        `Saved Instagram token could not be read back from Supabase: ${readbackErr.message}`
      );
    }

    if (!readbackRow || !readbackRow.encrypted_access_token) {
      throw new Error(
        'Readback verification failed: persisted Instagram credential row was not returned by Supabase.'
      );
    }

    // Decrypt the stored ciphertext retrieved from Supabase and verify exact token integrity
    const decryptedReadback = decryptAccessToken(readbackRow.encrypted_access_token);
    if (!timingSafeSha256Equal(decryptedReadback, plainToken)) {
      throw new TokenDecryptionError(
        'Readback verification failed: decrypted Supabase token does not match submitted token.'
      );
    }

    if (String(readbackRow.instagram_user_id || '').trim() !== accountId) {
      throw new Error(
        'Readback verification failed: persisted Instagram Business Account ID mismatch.'
      );
    }

    return {
      persisted: true,
      readbackVerified: true,
      decryptedToken: decryptedReadback,
      workspaceId,
      clientId,
      organizationId: organizationId || null,
      igBusinessAccountId: readbackRow.instagram_user_id,
      igUsername: readbackRow.instagram_username || null,
      dbConnectionStatus: readbackRow.connection_status || dbStatus,
      updatedAt: readbackRow.updated_at || nowIso
    };
  }

  /**
   * Resolves the authoritative persisted Instagram credential from Supabase for an
   * authenticated user/workspace/client scope. Strictly scoped by workspace_id.
   * Never silently falls back to environment variables if a persisted record exists
   * (including when decryption fails or DB status is Expired).
   */
  public static async resolvePersistedInstagramCredential(scope: {
    workspaceId?: string;
    organizationId?: string | null;
    clientId?: string;
    userId?: string;
  }): Promise<PersistedInstagramCredentialResolution> {
    const adminClient = this.getAdminClient();
    if (!adminClient) {
      return { found: false, reason: 'NO_ADMIN_CLIENT' };
    }

    let workspaceId = scope.workspaceId?.trim();
    if (!workspaceId || !isUuidLike(workspaceId)) {
      if (!scope.userId) {
        return { found: false, reason: 'UNAUTHENTICATED_NO_SCOPE' };
      }
      const resolved = await this.resolveUserPrimaryWorkspaceId(
        adminClient,
        scope.userId,
        scope.organizationId || undefined
      );
      workspaceId = resolved.workspaceId;
    }

    if (!workspaceId) {
      return { found: false, reason: 'NO_WORKSPACE_RESOLVED' };
    }

    let row: any = null;
    const explicitClientId = scope.clientId?.trim() || '';

    // 1. Exact (workspace_id, client_id) lookup when clientId is explicitly provided.
    //    Strictly isolate credentials per client: NEVER leak another client's token when clientId is specified.
    if (explicitClientId) {
      const { data, error } = await adminClient
        .from('instagram_integrations')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('client_id', explicitClientId)
        .maybeSingle();

      if (error && error.code !== 'PGRST116') {
        if (error.code === '42P01' || error.code === 'PGRST205') {
          return { found: false, reason: 'TABLE_NOT_FOUND' };
        }
        return {
          found: true,
          errorCodeName: 'STORAGE_UNAVAILABLE',
          decryptionError: `Failed to query persisted Instagram credentials: ${error.message}`,
          workspaceId,
          clientId: explicitClientId
        };
      }
      if (!data) {
        return {
          found: false,
          reason: 'NO_CLIENT_CREDENTIAL',
          workspaceId,
          clientId: explicitClientId
        };
      }
      row = data;
    } else {
      // 2. Workspace-level lookup only when caller omitted clientId
      const { data: wsRows, error: wsErr } = await adminClient
        .from('instagram_integrations')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('updated_at', { ascending: false })
        .limit(1);

      if (wsErr) {
        if (wsErr.code === '42P01' || wsErr.code === 'PGRST205') {
          return { found: false, reason: 'TABLE_NOT_FOUND' };
        }
        return {
          found: true,
          errorCodeName: 'STORAGE_UNAVAILABLE',
          decryptionError: `Failed to query workspace Instagram credentials: ${wsErr.message}`,
          workspaceId
        };
      }
      row = Array.isArray(wsRows) && wsRows.length > 0 ? wsRows[0] : null;
    }

    if (!row) {
      return { found: false, reason: 'NO_PERSISTED_CREDENTIAL' };
    }

    const expiresAtMs = row.token_expires_at ? Date.parse(String(row.token_expires_at)) : NaN;
    const isTimestampExpired = Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();
    const effectiveDbStatus: 'Connected' | 'Expired' | 'Error' | 'Revoked' =
      isTimestampExpired && row.connection_status === 'Connected'
        ? 'Expired'
        : row.connection_status;
    const mappedStatus = mapDbStatusToGraphStatus(effectiveDbStatus);

    // Always attempt decryption when encrypted_access_token is stored so encryption key
    // drift across deployments is surfaced immediately instead of masked.
    try {
      const decryptedToken = decryptAccessToken(row.encrypted_access_token);
      return {
        found: true,
        accessToken: decryptedToken,
        igBusinessAccountId: row.instagram_user_id,
        igUsername: row.instagram_username || null,
        connectionStatus: mappedStatus,
        dbConnectionStatus: effectiveDbStatus,
        workspaceId: row.workspace_id,
        clientId: row.client_id,
        organizationId: row.organization_id || null,
        updatedAt: row.updated_at || null,
        tokenExpiresAt: row.token_expires_at || null
      };
    } catch (err: any) {
      const errorCodeName =
        err instanceof EncryptionConfigurationError
          ? 'ENCRYPTION_KEY_MISSING'
          : err instanceof TokenDecryptionError
          ? 'TOKEN_DECRYPTION_FAILED'
          : 'TOKEN_DECRYPTION_FAILED';

      return {
        found: true,
        igBusinessAccountId: row.instagram_user_id,
        igUsername: row.instagram_username || null,
        connectionStatus: 'Error',
        dbConnectionStatus: row.connection_status,
        workspaceId: row.workspace_id,
        clientId: row.client_id,
        organizationId: row.organization_id || null,
        updatedAt: row.updated_at || null,
        tokenExpiresAt: row.token_expires_at || null,
        errorCodeName,
        decryptionError:
          err?.message ||
          'Stored encrypted Instagram token could not be decrypted. Verify encryption key stability and reconnect Instagram.'
      };
    }
  }

  /**
   * Updates connection_status (and optional token_expires_at) on an already-persisted workspace/client row
   * without changing the encrypted token unless reconnecting/refreshing.
   */
  public static async updatePersistedConnectionStatus(params: {
    workspaceId: string;
    clientId: string;
    connectionStatus: InstagramGraphConnectionStatus;
    reauthReason?: 'Expired' | 'Revoked';
    tokenExpiresAt?: string | null;
    igUsername?: string | null;
  }): Promise<void> {
    const adminClient = this.getAdminClient();
    if (!adminClient || !params.workspaceId || !params.clientId) return;

    const dbStatus = mapGraphStatusToDbStatus(params.connectionStatus, params.reauthReason);
    const updatePayload: Record<string, any> = {
      connection_status: dbStatus,
      updated_at: new Date().toISOString()
    };
    if (params.igUsername) {
      updatePayload.instagram_username = params.igUsername;
    }
    if (params.tokenExpiresAt !== undefined) {
      updatePayload.token_expires_at = params.tokenExpiresAt;
    }

    try {
      await adminClient
        .from('instagram_integrations')
        .update(updatePayload)
        .eq('workspace_id', params.workspaceId)
        .eq('client_id', params.clientId);
    } catch {
      // Non-fatal status sync failure
    }
  }

  /**
   * Encrypts and persists a Meta-refreshed token + expiration onto an existing workspace/client row,
   * verifying readback and decryption integrity before confirming.
   */
  public static async updatePersistedRefreshedToken(params: {
    workspaceId: string;
    clientId: string;
    accessToken: string;
    tokenExpiresAt?: string | null;
  }): Promise<{ updated: boolean; tokenExpiresAt?: string | null }> {
    const adminClient = this.getAdminClient();
    if (!adminClient || !params.workspaceId || !params.clientId || !params.accessToken?.trim()) {
      return { updated: false };
    }
    const keyStatus = getEncryptionKeyConfigurationStatus();
    if (!keyStatus.configured) {
      return { updated: false };
    }

    const plainToken = params.accessToken.trim();
    const encryptedToken = encryptAccessToken(plainToken);
    const nowIso = new Date().toISOString();
    const updatePayload: Record<string, any> = {
      encrypted_access_token: encryptedToken,
      connection_status: 'Connected',
      updated_at: nowIso
    };
    if (params.tokenExpiresAt !== undefined) {
      updatePayload.token_expires_at = params.tokenExpiresAt;
    }

    const { error } = await adminClient
      .from('instagram_integrations')
      .update(updatePayload)
      .eq('workspace_id', params.workspaceId)
      .eq('client_id', params.clientId);

    if (error) {
      return { updated: false };
    }

    const { data: readbackRow, error: readErr } = await adminClient
      .from('instagram_integrations')
      .select('encrypted_access_token, token_expires_at')
      .eq('workspace_id', params.workspaceId)
      .eq('client_id', params.clientId)
      .maybeSingle();

    if (readErr || !readbackRow?.encrypted_access_token) {
      return { updated: false };
    }

    try {
      const decrypted = decryptAccessToken(readbackRow.encrypted_access_token);
      if (!timingSafeSha256Equal(decrypted, plainToken)) {
        return { updated: false };
      }
      return { updated: true, tokenExpiresAt: readbackRow.token_expires_at || params.tokenExpiresAt || null };
    } catch {
      return { updated: false };
    }
  }

  /**
   * Safe helper to compare token equivalence without exposing raw token material.
   */
  public static tokenFingerprint(token?: string): string | null {
    if (!token || !token.trim()) return null;
    return hashSha256Hex(token.trim()).slice(0, 16);
  }
}
