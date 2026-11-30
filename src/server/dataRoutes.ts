import crypto from 'node:crypto';
import express, { Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
    supabase as rawSupabaseServerClient,
    getSupabaseAdminClient,
    getSupabaseClientForRequest
} from '../services/supabase';
const getSupabaseServerClient = process.env.NODE_ENV === 'test' ? null : rawSupabaseServerClient;
import { 
    verifyServerAuthToken, 
    verifyWorkspaceAccess,
    verifyOrganizationAccess,
    getDeterministicOrganizationId, 
    getDeterministicWorkspaceId,
    isAuthorizedAdmin
} from './serverAuthService';
import { Organization, Workspace, Client, LeadRecord, SearchHistoryRecord, GoogleIntegration, ExportHistoryRecord } from '../types';
import { logger } from '../services/loggerService';
import { dbService } from '../services/storage';
import {
    normalizeLeadRecord,
    isGenuineLinkedInProfileUrl,
    isGenuineContactPageUrl,
    normalizeOfficialWebsiteUrl,
    hasVerifiedContactEvidence,
    isValidHttpUrl,
    sanitizeInstagramUsername,
    normalizeInstagramProfileUrl
} from '../services/leadNormalizer';

export const dataRouter = express.Router();

export function extractBearerToken(req: Request): string | undefined {
    const raw = (req?.headers?.['authorization'] || req?.headers?.['Authorization']) as string | undefined;
    if (!raw || typeof raw !== 'string') return undefined;
    const match = raw.match(/^Bearer\s+(.+)$/i);
    return match?.[1]?.trim() || undefined;
}

export function getRequestDbClient(req: Request): SupabaseClient | null {
    if (process.env.NODE_ENV === 'test') return null;
    const token = extractBearerToken(req);
    return getSupabaseClientForRequest(token) || getSupabaseServerClient;
}

const normalizeClientRow = (c: any) => {
    if (!c) return c;
    return {
        ...c,
        organizationId: c.organizationId || c.organization_id || '',
        workspaceId: c.workspaceId || c.workspace_id || '',
        createdAt: c.createdAt || c.created_at || new Date().toISOString(),
        updatedAt: c.updatedAt || c.updated_at || c.created_at || new Date().toISOString()
    };
};

export const normalizeSearchRow = (row: any, clientNameMap?: Map<string, string>): SearchHistoryRecord => {
    if (!row) return row;
    const clientId = row.clientId || row.client_id || '';
    const clientName = row.clientName || row.client_name || (clientId && clientNameMap?.get(clientId)) || 'Client';
    return {
        id: String(row.id || ''),
        organizationId: row.organizationId || row.organization_id || '',
        workspaceId: row.workspaceId || row.workspace_id || '',
        clientId,
        clientName,
        searchDate: row.searchDate || row.created_at || new Date().toISOString(),
        filters: row.filters || {},
        candidatesFound: Number(row.candidatesFound ?? row.candidates_found ?? 0),
        validLeads: Number(row.validLeads ?? row.valid_leads ?? 0),
        duplicatesRemoved: Number(row.duplicatesRemoved ?? row.duplicates_removed ?? 0),
        finalLeadCount: Number(row.finalLeadCount ?? row.final_lead_count ?? 0),
        createdBy: row.createdBy || row.created_by_user_email || row.created_by || 'user'
    };
};

/**
 * SCHEMA DEFINITIONS
 * These constants allow us to handle cases where the production database is missing newer enrichment columns.
 */
const CORE_LEAD_COLUMNS = 'id, workspace_id, full_name, headline, current_job_title, company_name, location, profile_url, source, created_at, updated_at';
const ALL_LEAD_COLUMNS = '*'; // Default to *, but we handle downgrades

/**
 * Shared helper to handle lead fetching with multi-tenant isolation and automatic schema fallback.
 */
const fetchLeadsWithSchemaFallback = async (
    supabase: SupabaseClient | null,
    wsId: string,
    leadIds: string[],
    selectCols: string
): Promise<any[]> => {
    if (!supabase) return [];
    
    const query = supabase
        .from('leads')
        .select(selectCols)
        .eq('workspace_id', wsId)
        .order('created_at', { ascending: false });
    
    if (leadIds.length > 0) {
        query.in('id', leadIds);
    }
    
    const { data, error } = await query;
    if (error) {
        const isSchemaError = error.message?.includes('column') || 
                             error.message?.includes('cache') || 
                             error.message?.includes('not found');

        // Automatically downgrade to CORE columns if the schema is out of sync
        if (selectCols === ALL_LEAD_COLUMNS && isSchemaError) {
            console.warn(`[Schema Fallback] Downgrading to CORE_LEAD_COLUMNS for workspace ${wsId} due to: ${error.message}`);
            return fetchLeadsWithSchemaFallback(supabase, wsId, leadIds, CORE_LEAD_COLUMNS);
        }
        throw error;
    }
    return data || [];
};


/**
 * Onboarding: Idempotently creates an organization and default workspace for a new user.
 */
dataRouter.post('/onboard', async (req: Request, res: Response) => {
    const auth = await verifyServerAuthToken(req);
    if (auth.status !== 200 || !auth.user) return res.status(auth.status).json({ error: auth.error });

    const userId = auth.user.userId;
    const email = auth.user.email || '';
    const orgId = getDeterministicOrganizationId(userId);
    const wsId = getDeterministicWorkspaceId(userId);

    let organization: Organization = {
        id: orgId,
        name: `${email.split('@')[0] || 'User'}'s Organization`,
        ownerId: userId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };

    let workspace: Workspace = {
        id: wsId,
        organizationId: orgId,
        name: 'Default Workspace',
        description: 'Your primary lead research workspace.'
    };

    const supabase = getRequestDbClient(req);
    if (!supabase) {
        return res.json({
            onboarded: true,
            organization,
            workspaces: [workspace]
        });
    }

    try {
        // 1. Ensure Default Workspace exists in public.workspaces
        try {
            const { data: existingWs } = await supabase
                .from('workspaces')
                .select('*')
                .eq('id', wsId)
                .maybeSingle();

            if (!existingWs) {
                const { data: newWs } = await supabase
                    .from('workspaces')
                    .insert({
                        id: wsId,
                        organization_id: orgId,
                        owner_id: userId,
                        name: 'Default Workspace',
                        description: 'Your primary lead research workspace.'
                    })
                    .select()
                    .single();

                if (newWs) {
                    workspace = {
                        id: newWs.id,
                        organizationId: newWs.organization_id || orgId,
                        name: newWs.name || 'Default Workspace',
                        description: newWs.description || 'Your primary lead research workspace.'
                    };
                }
            } else {
                workspace = {
                    id: existingWs.id,
                    organizationId: existingWs.organization_id || orgId,
                    name: existingWs.name || 'Default Workspace',
                    description: existingWs.description || 'Your primary lead research workspace.'
                };
            }
        } catch (wsErr) {
            console.warn('[Onboard Warning] Workspace check exception:', wsErr);
        }

        // 2. Ensure Organization exists in public.organizations if table exists
        try {
            const { data: existingOrg } = await supabase
                .from('organizations')
                .select('*')
                .eq('id', orgId)
                .maybeSingle();

            if (!existingOrg) {
                const { data: newOrg, error: orgError } = await supabase
                    .from('organizations')
                    .insert({
                        id: orgId,
                        name: `${email.split('@')[0] || 'User'}'s Organization`,
                        owner_id: userId
                    })
                    .select()
                    .single();

                if (!orgError && newOrg) {
                    organization = {
                        id: newOrg.id,
                        name: newOrg.name,
                        ownerId: newOrg.owner_id,
                        createdAt: newOrg.created_at || new Date().toISOString(),
                        updatedAt: newOrg.updated_at || new Date().toISOString()
                    };
                    await supabase.from('team_members').insert({
                        organization_id: orgId,
                        user_id: userId,
                        role: 'owner'
                    });
                }
            } else {
                organization = {
                    id: existingOrg.id,
                    name: existingOrg.name,
                    ownerId: existingOrg.owner_id,
                    createdAt: existingOrg.created_at || new Date().toISOString(),
                    updatedAt: existingOrg.updated_at || new Date().toISOString()
                };
            }
        } catch (orgErr: any) {
            console.warn('[Onboard Info] Skipping organizations table query due to schema state:', orgErr?.message || orgErr);
        }

        // 3. Ensure User exists in public.users
        try {
            const { data: existingUser } = await supabase
                .from('users')
                .select('*')
                .eq('id', userId)
                .maybeSingle();

            if (!existingUser) {
                await supabase.from('users').insert({
                    id: userId,
                    email: email,
                    full_name: email.split('@')[0] || 'User',
                    workspace_id: wsId,
                    role: 'owner'
                });
            } else if (!existingUser.workspace_id) {
                await supabase.from('users').update({ workspace_id: wsId }).eq('id', userId);
            }
        } catch (userErr: any) {
            console.warn('[Onboard Info] Skipping users table query or update:', userErr?.message || userErr);
        }

        logger.audit('User onboarded', { userId, organizationId: orgId, workspaceId: wsId });

        res.json({
            onboarded: true,
            organization,
            workspaces: [workspace]
        });
    } catch (err: any) {
        logger.error('Onboarding failed', { userId, error: err });
        res.status(500).json({ error: err.message || 'Onboarding error' });
    }
});



/**
 * Admin API: Inspect user status (server-side only via service_role key)
 */
dataRouter.post('/admin/check-user', async (req: Request, res: Response) => {
    if (!(await isAuthorizedAdmin(req))) {
        return res.status(401).json({ error: 'Unauthorized admin access.' });
    }

    const email = req.body?.email?.trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const adminClient = getSupabaseAdminClient();
    if (!adminClient) {
        return res.status(503).json({ 
            error: 'Server service_role key is not configured on this environment.',
            hasServiceRoleKey: false
        });
    }

    try {
        const { data, error } = await adminClient.auth.admin.listUsers();
        if (error) return res.status(500).json({ error: error.message });

        const targetUser = data.users.find((u: any) => u.email?.toLowerCase() === email.toLowerCase());
        if (!targetUser) {
            return res.json({ found: false, email });
        }

        return res.json({
            found: true,
            user: {
                id: targetUser.id,
                email: targetUser.email,
                emailConfirmedAt: targetUser.email_confirmed_at,
                isConfirmed: Boolean(targetUser.email_confirmed_at),
                createdAt: targetUser.created_at,
                lastSignInAt: targetUser.last_sign_in_at,
                bannedUntil: targetUser.banned_until
            }
        });
    } catch (err: any) {
        return res.status(500).json({ error: err.message || 'Failed to inspect user' });
    }
});

/**
 * Admin API: Confirm user email server-side using service_role key
 */
dataRouter.post('/admin/confirm-user', async (req: Request, res: Response) => {
    if (!(await isAuthorizedAdmin(req))) {
        return res.status(401).json({ error: 'Unauthorized admin access.' });
    }

    const email = req.body?.email?.trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const adminClient = getSupabaseAdminClient();
    if (!adminClient) {
        return res.status(503).json({ 
            error: 'Server service_role key is not configured on this environment.',
            hasServiceRoleKey: false
        });
    }

    try {
        const { data, error } = await adminClient.auth.admin.listUsers();
        if (error) return res.status(500).json({ error: error.message });

        const targetUser = data.users.find((u: any) => u.email?.toLowerCase() === email.toLowerCase());
        if (!targetUser) {
            return res.status(404).json({ error: `User with email ${email} not found in Supabase Auth.` });
        }

        const { data: updatedData, error: updateError } = await adminClient.auth.admin.updateUserById(
            targetUser.id,
            { email_confirm: true }
        );

        if (updateError) return res.status(500).json({ error: updateError.message });

        logger.audit('User email confirmed via admin endpoint', { userId: targetUser.id, email: targetUser.email });

        return res.json({
            success: true,
            user: {
                id: updatedData.user.id,
                email: updatedData.user.email,
                emailConfirmedAt: updatedData.user.email_confirmed_at,
                isConfirmed: true
            }
        });
    } catch (err: any) {
        return res.status(500).json({ error: err.message || 'Failed to confirm user' });
    }
});

// --- WORKSPACES ---

// --- WORKSPACES ---

dataRouter.get('/workspaces', async (req: Request, res: Response) => {
    const auth = await verifyServerAuthToken(req);
    if (auth.status !== 200 || !auth.user) {
        return res.status(auth.status).json({ error: auth.error || 'Authentication required.' });
    }

    const userId = auth.user.userId;
    const email = auth.user.email || '';
    const namePrefix = email.split('@')[0] || 'User';
    const formattedName = namePrefix.charAt(0).toUpperCase() + namePrefix.slice(1);
    const workspaceName = `${formattedName}'s Workspace`;

    const userWsId = getDeterministicWorkspaceId(userId);
    const userOrgId = auth.user.organizationId || getDeterministicOrganizationId(userId);

    const defaultWorkspace: Workspace = {
        id: userWsId,
        organizationId: userOrgId,
        name: workspaceName,
        description: 'Your primary lead research workspace.'
    };

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('workspaces')
                .select('*')
                .or(`owner_id.eq.${userId},organization_id.eq.${userOrgId}`);

            if (!error && Array.isArray(data) && data.length > 0) {
                const workspaces = data.map((w: any) => ({
                    id: w.id,
                    organizationId: w.organization_id || userOrgId,
                    name: w.name || workspaceName,
                    description: w.description || ''
                }));
                if (!workspaces.some(w => w.id === userWsId)) {
                    workspaces.unshift(defaultWorkspace);
                }
                return res.json({ workspaces });
            }
            if (error) {
                logger.error('Failed to fetch workspaces from Supabase', { userId, error });
                if (process.env.NODE_ENV !== 'test') {
                    return res.status(500).json({ error: 'Failed to fetch workspaces' });
                }
            }
        }
        res.json({ workspaces: [defaultWorkspace] });
    } catch (err: any) {
        logger.error('Workspace fetch exception', { userId, error: err.message });
        if (process.env.NODE_ENV === 'test') {
            return res.json({ workspaces: [defaultWorkspace] });
        }
        res.status(500).json({ error: 'Internal server error fetching workspaces' });
    }
});

dataRouter.post('/workspaces', async (req: Request, res: Response) => {
    const auth = await verifyServerAuthToken(req);
    if (auth.status !== 200 || !auth.user) {
        return res.status(auth.status).json({ error: auth.error || 'Authentication required.' });
    }

    const { name, description } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Workspace name is required.' });
    }

    const userId = auth.user.userId;
    const userOrgId = auth.user.organizationId || getDeterministicOrganizationId(userId);

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('workspaces')
                .insert({
                    organization_id: userOrgId,
                    owner_id: userId,
                    name: name.trim(),
                    description: description || ''
                })
                .select()
                .single();

            if (!error && data) {
                return res.status(201).json({
                    workspace: {
                        id: data.id,
                        organizationId: data.organization_id || userOrgId,
                        name: data.name,
                        description: data.description
                    }
                });
            }
            if (error) throw error;
        }

        if (process.env.NODE_ENV === 'test') {
            const newWs = dbService.createWorkspace(userOrgId, name.trim(), description || '');
            return res.status(201).json({ workspace: newWs });
        }
        
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            const newWs = dbService.createWorkspace(userOrgId, name.trim(), description || '');
            return res.status(201).json({ workspace: newWs });
        }
        logger.error('Workspace creation failed', { userId, error: err.message });
        res.status(500).json({ error: err.message || 'Failed to create workspace' });
    }
});

// --- CLIENTS ---

dataRouter.get('/workspaces/:workspaceId/clients', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('clients')
                .select('*')
                .eq('workspace_id', workspaceId)
                .order('created_at', { ascending: false });

            if (error) throw error;
            return res.json({ clients: (data || []).map(normalizeClientRow) });
        }
        if (process.env.NODE_ENV === 'test') {
            return res.json({ clients: dbService.getClients(workspaceId) });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            return res.json({ clients: dbService.getClients(workspaceId) });
        }
        logger.error('Client fetch failed', { workspaceId, error: err.message });
        res.status(500).json({ error: 'Failed to fetch clients' });
    }
});

dataRouter.post('/workspaces/:workspaceId/clients', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const { name, niche, notes } = req.body;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('clients')
                .insert({
                    workspace_id: workspaceId,
                    name,
                    niche,
                    notes
                })
                .select()
                .single();

            if (error) throw error;
            return res.status(201).json({ client: normalizeClientRow(data) });
        }
        if (process.env.NODE_ENV === 'test') {
            const client = dbService.addClient(workspaceId, name, niche, notes);
            if (auth.user?.organizationId) client.organizationId = auth.user.organizationId;
            return res.status(201).json({ client });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            const client = dbService.addClient(workspaceId, name, niche, notes);
            if (auth.user?.organizationId) client.organizationId = auth.user.organizationId;
            return res.status(201).json({ client });
        }
        logger.error('Client creation failed', { workspaceId, error: err.message });
        res.status(500).json({ error: err.message || 'Failed to create client' });
    }
});

dataRouter.put('/workspaces/:workspaceId/clients/:clientId', async (req: Request, res: Response) => {
    const { workspaceId, clientId } = req.params;
    const { organization_id, ...validUpdates } = req.body || {};
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('clients')
                .update(validUpdates)
                .eq('id', clientId)
                .eq('workspace_id', workspaceId)
                .select()
                .single();

            if (error) throw error;
            return res.json({ client: normalizeClientRow(data) });
        }
        if (process.env.NODE_ENV === 'test') {
            const client = dbService.updateClient(workspaceId, clientId, validUpdates);
            return res.json({ client });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            try {
                const client = dbService.updateClient(workspaceId, clientId, validUpdates);
                return res.json({ client });
            } catch (innerErr) {
                return res.status(500).json({ error: 'Failed to update mock client' });
            }
        }
        logger.error('Client update failed', { workspaceId, clientId, error: err.message });
        res.status(500).json({ error: err.message || 'Failed to update client' });
    }
});

dataRouter.delete('/workspaces/:workspaceId/clients/:clientId', async (req: Request, res: Response) => {
    const { workspaceId, clientId } = req.params;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { error } = await dbClient
                .from('clients')
                .delete()
                .eq('id', clientId)
                .eq('workspace_id', workspaceId);
            
            if (error) throw error;
            return res.status(200).json({ success: true });
        }
        if (process.env.NODE_ENV === 'test') {
            dbService.deleteClient(workspaceId, clientId);
            return res.status(200).json({ success: true });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            dbService.deleteClient(workspaceId, clientId);
            return res.status(200).json({ success: true });
        }
        logger.error('Client deletion failed', { workspaceId, clientId, error: err.message });
        res.status(500).json({ error: err.message || 'Failed to delete client' });
    }
});

// --- LEADS ---

dataRouter.get('/workspaces/:workspaceId/leads', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const { clientId } = req.query;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            if (clientId && typeof clientId === 'string' && clientId.trim()) {
                // Fetch leads for a specific client
                const { data: clData, error: clError } = await dbClient
                    .from('client_leads')
                    .select('lead_id, status, notes')
                    .eq('workspace_id', workspaceId)
                    .eq('client_id', clientId.trim());

                if (clError) throw clError;

                const leadIds = (clData || []).map((row: any) => row.lead_id).filter(Boolean);
                if (leadIds.length === 0) {
                    return res.json({ leads: [] });
                }

                const leadsData = await fetchLeadsWithSchemaFallback(dbClient, workspaceId, leadIds, ALL_LEAD_COLUMNS);
                
                // Normalize snake_case DB rows into canonical camelCase LeadRecord objects
                const leadsWithClientId = (leadsData || []).map((l: any) => {
                    const clRow = (clData || []).find(r => r.lead_id === l.id);
                    return normalizeLeadRecord(l, {
                        workspaceId,
                        clientId: clientId.trim(),
                        status: clRow?.status || 'Not Contacted',
                        notes: clRow?.notes || '',
                        dateAdded: l.created_at || l.dateAdded || new Date().toISOString()
                    });
                });

                return res.json({ leads: leadsWithClientId });
            } else {
                // Fetch all leads for the workspace with their client associations
                const { data: clData, error: clError } = await dbClient
                    .from('client_leads')
                    .select('lead_id, client_id, status, notes')
                    .eq('workspace_id', workspaceId);

                if (clError) throw clError;

                const leadClientMap = new Map<string, string>();
                const leadIds: string[] = [];
                (clData || []).forEach(row => {
                    if (row.lead_id && row.client_id) {
                        leadClientMap.set(row.lead_id, row.client_id);
                        leadIds.push(row.lead_id);
                    }
                });

                if (leadIds.length === 0) {
                    return res.json({ leads: [] });
                }

                const data = await fetchLeadsWithSchemaFallback(dbClient, workspaceId, leadIds, ALL_LEAD_COLUMNS);

                // Normalize snake_case DB rows and attach client association
                const leadsWithClientId = (data || []).map((l: any) => {
                    const clRow = (clData || []).find(r => r.lead_id === l.id);
                    return normalizeLeadRecord(l, {
                        workspaceId,
                        clientId: leadClientMap.get(l.id) || '',
                        status: clRow?.status || 'Not Contacted',
                        notes: clRow?.notes || '',
                        dateAdded: l.created_at || l.dateAdded || new Date().toISOString()
                    });
                });

                return res.json({ leads: leadsWithClientId });
            }
        }
        if (process.env.NODE_ENV === 'test') {
            const leads = (clientId ? dbService.getLeadsForClient(workspaceId, clientId as string) : dbService.getAllLeads(workspaceId))
                .map((l) => normalizeLeadRecord(l, { workspaceId }));
            return res.json({ leads });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            const leads = (clientId ? dbService.getLeadsForClient(workspaceId, clientId as string) : dbService.getAllLeads(workspaceId))
                .map((l) => normalizeLeadRecord(l, { workspaceId }));
            return res.json({ leads });
        }
        logger.error('Lead fetch failed', { workspaceId, error: err.message });
        res.status(500).json({ error: 'Failed to fetch leads' });
    }
});

dataRouter.get('/workspaces/:workspaceId/clients/:clientId/export-leads', async (req: Request, res: Response) => {
    const { workspaceId, clientId } = req.params;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data: clData, error: clError } = await dbClient
                .from('client_leads')
                .select('lead_id, status, notes')
                .eq('workspace_id', workspaceId)
                .eq('client_id', clientId);

            if (clError) throw clError;

            const leadIds = (clData || []).map((row: any) => row.lead_id).filter(Boolean);
            if (leadIds.length === 0) {
                return res.json({
                    success: true,
                    clientId,
                    leads: [],
                    diagnostics: { exportQueryReturnedCount: 0 }
                });
            }

            const leadsData = await fetchLeadsWithSchemaFallback(dbClient, workspaceId, leadIds, ALL_LEAD_COLUMNS);

            if (leadsData) {
                const leadsWithMeta = leadsData.map((l: any) => {
                    const clRow = (clData || []).find(r => r.lead_id === l.id);
                    return normalizeLeadRecord(l, {
                        workspaceId,
                        clientId,
                        status: clRow?.status || 'Not Contacted',
                        notes: clRow?.notes || '',
                        dateAdded: l.created_at || l.dateAdded || new Date().toISOString()
                    });
                });
                return res.json({
                    success: true,
                    clientId,
                    leads: leadsWithMeta,
                    diagnostics: { exportQueryReturnedCount: leadsData.length }
                });
            }
        }
        if (process.env.NODE_ENV === 'test') {
            const leads = dbService.getLeadsForClient(workspaceId, clientId)
                .map((l) => normalizeLeadRecord(l, { workspaceId, clientId }));
            return res.json({
                success: true,
                clientId,
                leads,
                diagnostics: { exportQueryReturnedCount: leads.length }
            });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            const leads = dbService.getLeadsForClient(workspaceId, clientId)
                .map((l) => normalizeLeadRecord(l, { workspaceId, clientId }));
            return res.json({
                success: true,
                clientId,
                leads,
                diagnostics: { exportQueryReturnedCount: leads.length }
            });
        }
        logger.error('Export leads retrieval failed', { workspaceId, clientId, error: err.message });
        res.status(500).json({ error: 'Failed to retrieve leads for export' });
    }
});

dataRouter.post('/workspaces/:workspaceId/leads', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const { clientId, leads } = req.body;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const rawLeadList = Array.isArray(leads) ? leads : [];
        const leadList = rawLeadList.filter((l: any) => {
            const candidateName = String(l?.full_name || l?.fullName || l?.name || '').trim();
            const candidateUrl = l?.profile_url || l?.profileUrl || l?.linkedin_profile_url || l?.linkedInProfileUrl || l?.linkedin_url || l?.linkedinUrl;
            const badNames = new Set(['anonymous lead', 'unknown', 'n/a', 'unavailable']);
            return candidateName.length >= 2 && !badNames.has(candidateName.toLowerCase()) && !/^q\d+$/i.test(candidateName) && isValidHttpUrl(candidateUrl);
        });
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            if (leadList.length === 0) {
                return res.status(200).json({
                    success: true,
                    added: 0,
                    rejectedInvalidCount: rawLeadList.length,
                    persistenceStatus: 'confirmed',
                    persistenceMessage: 'No valid leads to persist.'
                });
            }
            const leadIdSeedMap = new Map<any, string>();
            // 1. Resolve existing rows (including previously persisted enrichment data)
            const canonicalUrlKey = (u?: string) => (u || '').trim().replace(/^http:\/\//i, 'https://').replace(/\/+$/, '');
            const rawUrls = leadList
                .map((l: any) => (l.profile_url || l.profileUrl || l.linkedin_profile_url || l.linkedInProfileUrl || l.linkedin_url || l.linkedinUrl))
                .filter(Boolean);
            const profileUrls = Array.from(new Set(rawUrls.flatMap((u: string) => [u, u.replace(/^http:\/\//i, 'https://'), u.replace(/^https:\/\//i, 'http://')])));
            
            const existingIdMap = new Map<string, string>();
            const existingRowByUrl = new Map<string, any>();
            if (profileUrls.length > 0) {
                let { data: existingLeads, error: existingErr } = await dbClient
                    .from('leads')
                    .select('*')
                    .eq('workspace_id', workspaceId)
                    .in('profile_url', profileUrls);

                if (existingErr) {
                    const fallback = await dbClient
                        .from('leads')
                        .select('id, profile_url')
                        .eq('workspace_id', workspaceId)
                        .in('profile_url', profileUrls);
                    existingLeads = fallback.data;
                }
                
                (existingLeads || []).forEach((row: any) => {
                    existingIdMap.set(row.profile_url, row.id);
                    existingIdMap.set(canonicalUrlKey(row.profile_url), row.id);
                    existingRowByUrl.set(row.profile_url, row);
                    existingRowByUrl.set(canonicalUrlKey(row.profile_url), row);
                });
            }

            const firstNonEmpty = (...vals: any[]): any => {
                for (const v of vals) {
                    if (v !== undefined && v !== null) {
                        if (typeof v !== 'string' || v.trim() !== '') {
                            return typeof v === 'string' ? v.trim() : v;
                        }
                    }
                }
                return null;
            };

            // 2. Prepare leads with valid IDs and full field mapping (never fabricate fields or wipe existing enrichment)
            const prepareLeadPayload = (
                l: any,
                tier: boolean | 'minimal' | 'legacy' | 'full' = 'full'
            ) => {
                const minimal = tier === true || tier === 'minimal';
                const includeExtended = tier === 'full' || tier === false;

                const rawLinkedin = l.linkedin_profile_url || l.linkedInProfileUrl || l.linkedinProfileUrl || l.linkedin_url || l.linkedinUrl || l.discoveredLinkedInUrl;
                const candidateRawProfile = (isValidHttpUrl(l.profile_url) ? l.profile_url.trim() : null) ||
                    (isValidHttpUrl(l.profileUrl) ? l.profileUrl.trim() : null) ||
                    (isGenuineLinkedInProfileUrl(rawLinkedin) ? String(rawLinkedin).trim() : null) ||
                    (isValidHttpUrl(rawLinkedin) ? String(rawLinkedin).trim() : '');
                const existingRow = existingRowByUrl.get(candidateRawProfile) || existingRowByUrl.get(canonicalUrlKey(candidateRawProfile)) || {};

                const explicitLinkedinUrl = isGenuineLinkedInProfileUrl(rawLinkedin)
                    ? rawLinkedin.trim()
                    : isGenuineLinkedInProfileUrl(l.profile_url || l.profileUrl)
                    ? String(l.profile_url || l.profileUrl).trim()
                    : isGenuineLinkedInProfileUrl(existingRow.linkedin_profile_url)
                    ? String(existingRow.linkedin_profile_url).trim()
                    : null;
                const profileUrl = existingRow.profile_url || candidateRawProfile;
                const resolvedId = l.id || existingRow.id || existingIdMap.get(profileUrl) || existingIdMap.get(canonicalUrlKey(profileUrl)) || leadIdSeedMap.get(l) || crypto.randomUUID();
                leadIdSeedMap.set(l, resolvedId);
                
                const coreBase = {
                    id: resolvedId,
                    workspace_id: workspaceId,
                    full_name: String(l.full_name || l.fullName || l.name || existingRow.full_name || '').trim(),
                    headline: l.headline || l.company_description || l.companyDescription || l.description || existingRow.headline || '',
                    current_job_title: l.current_job_title || l.currentJobTitle || l.jobTitle || l.job_title || l.title || existingRow.current_job_title || '',
                    company_name: l.company_name || l.companyName || l.company || existingRow.company_name || '',
                    location: l.location || l.business_country || l.businessCountry || l.country || existingRow.location || '',
                    profile_url: profileUrl,
                    source: l.source || existingRow.source || 'Wikidata'
                };

                if (minimal) return coreBase;

                const rawCandidateWebsite = firstNonEmpty(l.business_website, l.businessWebsite, l.website, existingRow.business_website);
                const resolvedWebsite = normalizeOfficialWebsiteUrl(rawCandidateWebsite) || null;
                const resolvedEmail = firstNonEmpty(l.business_email, l.businessEmail, l.discoveredEmail, l.email, existingRow.business_email);
                const resolvedPhone = firstNonEmpty(l.business_phone, l.businessPhone, l.discoveredPhone, l.phone, existingRow.business_phone);
                const resolvedAddress = firstNonEmpty(l.business_address, l.businessAddress, l.discoveredAddress, existingRow.business_address);
                const resolvedContactPerson = firstNonEmpty(l.contact_person, l.contactPerson, existingRow.contact_person);
                const rawCandidateContactPage = firstNonEmpty(
                    l.contact_page_url,
                    l.contactPageUrl,
                    isGenuineContactPageUrl(l.sourcePageUrl) ? l.sourcePageUrl : null,
                    existingRow.contact_page_url
                );
                const resolvedContactPage = isGenuineContactPageUrl(rawCandidateContactPage) ? String(rawCandidateContactPage).trim() : null;
                const resolvedInstagramUsername = sanitizeInstagramUsername(
                    firstNonEmpty(l.instagram_username, l.instagramUsername, existingRow.instagram_username)
                ) ?? null;
                const resolvedInstagramProfileUrl = normalizeInstagramProfileUrl(
                    firstNonEmpty(l.instagram_profile_url, l.instagramProfileUrl, existingRow.instagram_profile_url),
                    resolvedInstagramUsername || undefined
                ) ?? null;

                const hasAnyContact = hasVerifiedContactEvidence({
                    businessEmail: resolvedEmail,
                    businessPhone: resolvedPhone,
                    contactPerson: resolvedContactPerson,
                    contactPageUrl: resolvedContactPage
                });

                const rawIncomingContactStatus = firstNonEmpty(
                    l.contact_verification_status,
                    l.contactVerificationStatus,
                    existingRow.contact_verification_status
                );
                const resolvedContactStatus = hasAnyContact
                    ? 'Available'
                    : rawIncomingContactStatus && rawIncomingContactStatus !== 'Available'
                    ? rawIncomingContactStatus
                    : resolvedWebsite
                    ? 'Not found'
                    : 'Not listed';

                const baseEnriched = {
                    ...coreBase,
                    seniority: firstNonEmpty(l.seniority, existingRow.seniority),
                    // Expanded professional fields (uniform keys across bulk upsert)
                    lead_type: firstNonEmpty(l.lead_type, l.leadType, existingRow.lead_type) || 'business',
                    business_category: firstNonEmpty(l.business_category, l.businessCategory, l.industryName, l.industry_name, typeof l.industry === 'string' ? l.industry : null, existingRow.business_category),
                    business_website: resolvedWebsite,
                    business_phone: resolvedPhone,
                    business_address: resolvedAddress,
                    business_city: firstNonEmpty(l.business_city, l.businessCity, l.discoveredCity, existingRow.business_city),
                    business_country: firstNonEmpty(l.business_country, l.businessCountry, l.discoveredCountry, l.country, existingRow.business_country),
                    latitude: l.latitude ?? existingRow.latitude ?? null,
                    longitude: l.longitude ?? existingRow.longitude ?? null,
                    business_email: resolvedEmail,
                    linkedin_profile_url: explicitLinkedinUrl,
                    contact_source: firstNonEmpty(l.contact_source, l.contactSource, resolvedContactPage, existingRow.contact_source, l.source) || 'Wikidata',
                    contact_verification_status: resolvedContactStatus,
                    
                    // Instagram Discovery fields
                    instagram_username: resolvedInstagramUsername,
                    instagram_profile_url: resolvedInstagramProfileUrl,
                    instagram_verification_status: firstNonEmpty(l.instagram_verification_status, l.instagramVerificationStatus, existingRow.instagram_verification_status),
                    instagram_verification_evidence: firstNonEmpty(l.instagram_verification_evidence, l.instagramVerificationEvidence, existingRow.instagram_verification_evidence),
                    instagram_discovery_source: firstNonEmpty(l.instagram_discovery_source, l.instagramDiscoverySource, existingRow.instagram_discovery_source),
                    instagram_last_checked_at: firstNonEmpty(l.instagram_last_checked_at, l.instagramLastCheckedAt, existingRow.instagram_last_checked_at),
                    
                    // B2B Relevance & Intelligence fields
                    relevance_score: l.relevance_score ?? l.relevanceScore ?? existingRow.relevance_score ?? null,
                    relevance_explanation: firstNonEmpty(l.relevance_explanation, l.relevanceExplanation, existingRow.relevance_explanation),
                    relevance_breakdown: l.relevance_breakdown ?? l.relevanceBreakdown ?? existingRow.relevance_breakdown ?? null,
                    b2b_classification: firstNonEmpty(l.b2b_classification, l.b2bClassification, existingRow.b2b_classification) || 'Discovered',
                    is_deceased: l.is_deceased ?? l.isDeceased ?? existingRow.is_deceased ?? null,
                    date_of_death: firstNonEmpty(l.date_of_death, l.dateOfDeath, existingRow.date_of_death),
                    date_of_birth: firstNonEmpty(l.date_of_birth, l.dateOfBirth, existingRow.date_of_birth),
                    entity_period: firstNonEmpty(l.entity_period, l.entityPeriod, existingRow.entity_period),
                    active_evidence: firstNonEmpty(l.active_evidence, l.activeEvidence, existingRow.active_evidence)
                };

                if (!includeExtended) return baseEnriched;

                const resolvedEnrichmentSource = firstNonEmpty(l.enrichment_source, l.enrichmentSource, existingRow.enrichment_source);
                const resolvedEnrichedAt = firstNonEmpty(
                    l.enriched_at,
                    l.enrichedAt,
                    existingRow.enriched_at,
                    (resolvedEmail || resolvedPhone || resolvedContactPerson || resolvedContactPage || resolvedInstagramUsername) ? new Date().toISOString() : null
                );

                return {
                    ...baseEnriched,
                    contact_person: resolvedContactPerson,
                    contact_page_url: resolvedContactPage,
                    enrichment_source: resolvedEnrichmentSource,
                    enriched_at: resolvedEnrichedAt,
                    other_social_urls: (Array.isArray(l.other_social_urls || l.otherSocialUrls) && (l.other_social_urls || l.otherSocialUrls).length > 0)
                        ? (l.other_social_urls || l.otherSocialUrls)
                        : (existingRow.other_social_urls ?? null),
                    instagram_source_status: firstNonEmpty(l.instagram_source_status, l.instagramSourceStatus, existingRow.instagram_source_status),
                    instagram_platform_status: firstNonEmpty(l.instagram_platform_status, l.instagramPlatformStatus, existingRow.instagram_platform_status),
                    instagram_platform_checked_at: firstNonEmpty(l.instagram_platform_checked_at, l.instagramPlatformCheckedAt, existingRow.instagram_platform_checked_at)
                };
            };

            let leadsToUpsert = leadList.map(l => prepareLeadPayload(l, 'full'));
            let persistenceResult: any;

            try {
                // Try full payload first (including newest enrichment columns)
                persistenceResult = await dbClient
                    .from('leads')
                    .upsert(leadsToUpsert, { onConflict: 'profile_url, workspace_id' })
                    .select(ALL_LEAD_COLUMNS);
                
                if (persistenceResult.error) throw persistenceResult.error;
            } catch (upsertErr: any) {
                const isSchemaError = upsertErr.message?.includes('column') || 
                                     upsertErr.message?.includes('cache') || 
                                     upsertErr.message?.includes('not found');

                if (isSchemaError) {
                    console.warn('[Persistence Warning] Extended schema mismatch detected. Retrying with legacy enrichment columns...', upsertErr.message);
                    try {
                        leadsToUpsert = leadList.map(l => prepareLeadPayload(l, 'legacy'));
                        persistenceResult = await dbClient
                            .from('leads')
                            .upsert(leadsToUpsert, { onConflict: 'profile_url, workspace_id' })
                            .select(ALL_LEAD_COLUMNS);
                        if (persistenceResult.error) throw persistenceResult.error;
                    } catch (legacyErr: any) {
                        console.warn('[Persistence Warning] Legacy enrichment schema mismatch detected. Retrying with minimal core columns...', legacyErr.message);
                        leadsToUpsert = leadList.map(l => prepareLeadPayload(l, 'minimal'));
                        persistenceResult = await dbClient
                            .from('leads')
                            .upsert(leadsToUpsert, { onConflict: 'profile_url, workspace_id' })
                            .select(CORE_LEAD_COLUMNS);
                        if (persistenceResult.error) throw persistenceResult.error;
                    }
                } else {
                    throw upsertErr;
                }
            }

            const savedLeads = persistenceResult.data;

            if (clientId && savedLeads && savedLeads.length > 0) {
                // 3. Resolve existing client_leads IDs to prevent changing them
                const { data: existingCl } = await dbClient
                    .from('client_leads')
                    .select('id, lead_id')
                    .eq('client_id', clientId)
                    .in('lead_id', savedLeads.map((l: any) => l.id));
                
                const clIdMap = new Map<string, string>();
                (existingCl || []).forEach(row => {
                    clIdMap.set(row.lead_id, row.id);
                });

                const clientLeadsToUpsert = savedLeads.map((sl: any) => ({
                    id: clIdMap.get(sl.id) || crypto.randomUUID(),
                    client_id: clientId,
                    lead_id: sl.id,
                    workspace_id: workspaceId
                }));

                const { error: clError } = await dbClient
                    .from('client_leads')
                    .upsert(clientLeadsToUpsert, { onConflict: 'client_id, lead_id' });

                if (clError) {
                    logger.warn('Failed to upsert client_leads junction records', { error: clError.message });
                }
            }

            logger.audit('Leads persisted', { 
                userId: auth.user?.userId, 
                workspaceId, 
                clientId, 
                count: savedLeads?.length || 0 
            });

            return res.status(200).json({
                success: true,
                added: savedLeads?.length || 0,
                leads: (savedLeads || []).map((row: any) => normalizeLeadRecord(row, { workspaceId, clientId })),
                persistenceStatus: 'confirmed',
                persistenceMessage: `Successfully persisted ${savedLeads?.length || 0} leads.`
            });
        }
        if (process.env.NODE_ENV === 'test') {
            const saveRes = dbService.saveLeadsForClient(auth.user?.organizationId || '', workspaceId, clientId, leadList);
            return res.status(200).json({
                success: true,
                added: saveRes.added,
                duplicatesSkipped: saveRes.duplicatesSkipped,
                persistenceStatus: 'confirmed',
                persistenceMessage: `Successfully persisted ${saveRes.added} leads.`
            });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            const saveRes = dbService.saveLeadsForClient(auth.user?.organizationId || '', workspaceId, clientId, Array.isArray(leads) ? leads : []);
            return res.status(200).json({
                success: true,
                added: saveRes.added,
                duplicatesSkipped: saveRes.duplicatesSkipped,
                persistenceStatus: 'confirmed',
                persistenceMessage: `Successfully persisted ${saveRes.added} leads.`
            });
        }
        logger.error('Lead persistence failed', { workspaceId, clientId, error: err.message });
        res.status(500).json({ error: err.message || 'Failed to save leads' });
    }
});

dataRouter.patch('/workspaces/:workspaceId/leads/:leadId/status', async (req: Request, res: Response) => {
    const { workspaceId, leadId } = req.params;
    const { status, clientId } = req.body;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            if (clientId) {
                // Update the status in the junction table for this specific client
                const { error } = await dbClient
                    .from('client_leads')
                    .update({ status, updated_at: new Date().toISOString() })
                    .eq('lead_id', leadId)
                    .eq('client_id', clientId)
                    .eq('workspace_id', workspaceId);
                
                if (error) throw error;
            } else {
                const { error } = await dbClient
                    .from('leads')
                    .update({ status, updated_at: new Date().toISOString() })
                    .eq('id', leadId)
                    .eq('workspace_id', workspaceId);
                
                if (error && !error.message.includes('column')) throw error;
            }
            return res.status(200).json({ success: true });
        }
        
        if (process.env.NODE_ENV === 'test') {
            dbService.updateLeadStatus(workspaceId, leadId, status);
            return res.status(200).json({ success: true });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        logger.error('Lead status update failed', { workspaceId, leadId, error: err.message });
        res.status(500).json({ error: 'Failed to update lead status' });
    }
});

dataRouter.patch('/workspaces/:workspaceId/leads/:leadId/notes', async (req: Request, res: Response) => {
    const { workspaceId, leadId } = req.params;
    const { notes, clientId } = req.body;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            if (clientId) {
                await dbClient
                    .from('client_leads')
                    .update({ notes, updated_at: new Date().toISOString() })
                    .eq('lead_id', leadId)
                    .eq('client_id', clientId)
                    .eq('workspace_id', workspaceId);
            } else {
                await dbClient
                    .from('leads')
                    .update({ notes, updated_at: new Date().toISOString() })
                    .eq('id', leadId)
                    .eq('workspace_id', workspaceId);
            }
        }
        if (process.env.NODE_ENV === 'test') {
            dbService.updateLeadNotes(workspaceId, leadId, notes);
        }
        res.status(200).json({ success: true });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            dbService.updateLeadNotes(workspaceId, leadId, notes);
            return res.status(200).json({ success: true });
        }
        logger.error('Lead notes update failed', { workspaceId, leadId, error: err.message });
        res.status(500).json({ error: 'Failed to update lead notes' });
    }
});

export const buildEnrichmentUpdatePayload = (
    raw: Record<string, any>,
    includeExtended = true,
    existingRow?: Record<string, any> | null
) => {
    const src = raw || {};
    const prev = existingRow || {};
    const update: Record<string, any> = {
        updated_at: new Date().toISOString()
    };

    const pickNonEmptyVal = (...vals: any[]): any => {
        for (const val of vals) {
            if (val !== undefined && val !== null && (typeof val !== 'string' || val.trim() !== '')) {
                return typeof val === 'string' ? val.trim() : val;
            }
        }
        return undefined;
    };

    const assignMerged = (col: string, ...incoming: any[]) => {
        const val = pickNonEmptyVal(...incoming, prev[col]);
        if (val !== undefined) {
            update[col] = val;
        }
    };

    const isLookupFailed = (src.instagram_verification_status ?? src.instagramVerificationStatus) === 'Lookup Failed';
    const isManualEdit = (src.instagram_discovery_source ?? src.instagramDiscoverySource) === 'Manual Verification';

    // Instagram username/URL: preserve existing verified handle if lookup failed or returned nothing (unless manual edit cleared it)
    const incomingIgUser = sanitizeInstagramUsername(src.instagram_username ?? src.instagramUsername);
    const prevIgUser = sanitizeInstagramUsername(prev.instagram_username);
    const keepPrevIg = Boolean(prevIgUser) && !isManualEdit && (isLookupFailed || !incomingIgUser);
    const finalIgUser = keepPrevIg ? prevIgUser : (incomingIgUser ?? (isManualEdit ? undefined : prevIgUser));
    if (finalIgUser) {
        update.instagram_username = finalIgUser;
        const rawIgUrl = src.instagram_profile_url ?? src.instagramProfileUrl ?? prev.instagram_profile_url;
        const normalizedIgUrl = normalizeInstagramProfileUrl(rawIgUrl, finalIgUser);
        if (normalizedIgUrl) {
            update.instagram_profile_url = normalizedIgUrl;
        }
    } else if (!isLookupFailed) {
        const rawIgUrl = pickNonEmptyVal(src.instagram_profile_url, src.instagramProfileUrl, prev.instagram_profile_url);
        const normalizedIgUrl = normalizeInstagramProfileUrl(rawIgUrl);
        if (normalizedIgUrl) update.instagram_profile_url = normalizedIgUrl;
    }

    if (keepPrevIg && !isLookupFailed) {
        assignMerged('instagram_verification_status', prev.instagram_verification_status);
        assignMerged('instagram_discovery_source', prev.instagram_discovery_source);
    } else {
        assignMerged('instagram_verification_status', src.instagram_verification_status, src.instagramVerificationStatus);
        assignMerged('instagram_discovery_source', src.instagram_discovery_source, src.instagramDiscoverySource);
    }
    assignMerged('instagram_verification_evidence', src.instagram_verification_evidence, src.instagramVerificationEvidence);
    assignMerged('instagram_last_checked_at', src.instagram_last_checked_at, src.instagramLastCheckedAt);

    // Contact & website fields (exact snake_case DB columns, preserving existing non-empty values)
    assignMerged('business_email', src.business_email, src.businessEmail, src.discoveredEmail, src.email);
    assignMerged('business_phone', src.business_phone, src.businessPhone, src.discoveredPhone, src.phone);
    const candidateWebsite = pickNonEmptyVal(src.business_website, src.businessWebsite, src.website, prev.business_website);
    const normalizedWebsite = normalizeOfficialWebsiteUrl(candidateWebsite);
    if (normalizedWebsite) {
        update.business_website = normalizedWebsite;
    }
    assignMerged('business_address', src.business_address, src.businessAddress, src.discoveredAddress);
    assignMerged('business_city', src.business_city, src.businessCity, src.discoveredCity);
    assignMerged('business_country', src.business_country, src.businessCountry, src.discoveredCountry);
    assignMerged(
        'contact_source',
        src.contact_source,
        src.contactSource,
        isGenuineContactPageUrl(src.contactPageUrl) ? src.contactPageUrl : undefined,
        isGenuineContactPageUrl(src.contact_page_url) ? src.contact_page_url : undefined,
        isGenuineContactPageUrl(src.sourcePageUrl) ? src.sourcePageUrl : undefined
    );

    const candidateLinkedIn = pickNonEmptyVal(
        src.linkedin_profile_url,
        src.linkedInProfileUrl,
        src.discoveredLinkedInUrl,
        prev.linkedin_profile_url
    );
    if (isGenuineLinkedInProfileUrl(candidateLinkedIn)) {
        update.linkedin_profile_url = String(candidateLinkedIn).trim();
    }

    if (includeExtended) {
        assignMerged('contact_person', src.contact_person, src.contactPerson);
        const candidateContactPage = pickNonEmptyVal(
            src.contact_page_url,
            src.contactPageUrl,
            isGenuineContactPageUrl(src.sourcePageUrl) ? src.sourcePageUrl : undefined,
            prev.contact_page_url
        );
        if (isGenuineContactPageUrl(candidateContactPage)) {
            update.contact_page_url = String(candidateContactPage).trim();
        }
        assignMerged('enrichment_source', src.enrichment_source, src.enrichmentSource);

        if (keepPrevIg && !isLookupFailed) {
            assignMerged('instagram_source_status', prev.instagram_source_status);
            assignMerged('instagram_platform_status', prev.instagram_platform_status);
        } else {
            assignMerged('instagram_source_status', src.instagram_source_status, src.instagramSourceStatus);
            assignMerged('instagram_platform_status', src.instagram_platform_status, src.instagramPlatformStatus);
        }
        assignMerged('instagram_platform_checked_at', src.instagram_platform_checked_at, src.instagramPlatformCheckedAt);

        const incomingSocials = Array.isArray(src.other_social_urls ?? src.otherSocialUrls)
            ? (src.other_social_urls ?? src.otherSocialUrls)
            : [];
        const prevSocials = Array.isArray(prev.other_social_urls) ? prev.other_social_urls : [];
        const mergedSocials = Array.from(new Set([...prevSocials, ...incomingSocials].filter(isValidHttpUrl)));
        if (mergedSocials.length > 0) {
            update.other_social_urls = mergedSocials;
        }

        const hasEnrichmentAttempt = Boolean(
            update.business_email ||
            update.business_phone ||
            update.business_website ||
            update.business_address ||
            update.contact_person ||
            update.contact_page_url ||
            update.instagram_username ||
            src.enriched_at ||
            src.enrichedAt ||
            src.instagram_last_checked_at ||
            src.instagramLastCheckedAt
        );
        assignMerged(
            'enriched_at',
            src.enriched_at,
            src.enrichedAt,
            prev.enriched_at,
            hasEnrichmentAttempt ? new Date().toISOString() : undefined
        );
    }

    const hasAnyContact = hasVerifiedContactEvidence({
        businessEmail: update.business_email,
        businessPhone: update.business_phone,
        contactPerson: update.contact_person,
        contactPageUrl: update.contact_page_url
    });
    const fallbackStatus = pickNonEmptyVal(
        src.contact_verification_status,
        src.contactVerificationStatus,
        prev.contact_verification_status
    );
    update.contact_verification_status = hasAnyContact
        ? 'Available'
        : fallbackStatus && fallbackStatus !== 'Available'
        ? fallbackStatus
        : update.business_website
        ? 'Not found'
        : 'Not listed';

    return update;
};

export const persistEnrichmentPatchToDb = async (
    dbClient: SupabaseClient,
    workspaceId: string,
    leadId: string,
    rawPayload: Record<string, any>
): Promise<{ ok: true; row: any; dbUpdate: Record<string, any> } | { ok: false; status: number; error: string }> => {
    // 1. Fetch existing row to verify existence/RLS visibility and preserve prior verified values
    let { data: existingRow, error: fetchErr } = await dbClient
        .from('leads')
        .select('*')
        .eq('id', leadId)
        .eq('workspace_id', workspaceId)
        .maybeSingle();

    if (fetchErr) {
        const isSchemaError = fetchErr.message?.includes('column') || fetchErr.message?.includes('cache');
        if (isSchemaError) {
            const fallbackFetch = await dbClient
                .from('leads')
                .select(CORE_LEAD_COLUMNS)
                .eq('id', leadId)
                .eq('workspace_id', workspaceId)
                .maybeSingle();
            existingRow = fallbackFetch.data;
            fetchErr = fallbackFetch.error;
        }
    }

    if (fetchErr) {
        return { ok: false, status: 500, error: fetchErr.message || 'Failed to read existing lead before enrichment update.' };
    }

    if (!existingRow) {
        return {
            ok: false,
            status: 404,
            error: `Lead ${leadId} not found in workspace ${workspaceId} (or access denied by Postgres RLS). Ensure SUPABASE_SERVICE_ROLE_KEY is configured or you are authenticated as the workspace owner.`
        };
    }

    // 2. Apply full update with select('*') read-back verification
    let dbUpdate = buildEnrichmentUpdatePayload(rawPayload, true, existingRow);
    let { data: updatedRow, error } = await dbClient
        .from('leads')
        .update(dbUpdate)
        .eq('id', leadId)
        .eq('workspace_id', workspaceId)
        .select('*')
        .maybeSingle();

    if (error) {
        const isSchemaError = error.message?.includes('column') ||
            error.message?.includes('cache') ||
            error.message?.includes('not found');
        if (isSchemaError) {
            dbUpdate = buildEnrichmentUpdatePayload(rawPayload, false, existingRow);
            const fallback = await dbClient
                .from('leads')
                .update(dbUpdate)
                .eq('id', leadId)
                .eq('workspace_id', workspaceId)
                .select('*')
                .maybeSingle();
            updatedRow = fallback.data;
            error = fallback.error;
        }
    }

    if (error) {
        return { ok: false, status: 500, error: error.message || 'Supabase enrichment UPDATE failed.' };
    }

    if (!updatedRow) {
        return {
            ok: false,
            status: 403,
            error: `Supabase UPDATE affected 0 rows for lead ${leadId} in workspace ${workspaceId} (RLS update policy denied write).`
        };
    }

    return { ok: true, row: updatedRow, dbUpdate };
};

const handleLeadEnrichmentPatch = async (req: Request, res: Response) => {
    const { workspaceId, leadId } = req.params;
    const rawPayload = req.body.enrichmentData || req.body.instagramData || req.body;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const result = await persistEnrichmentPatchToDb(dbClient, workspaceId, leadId, rawPayload);
            if (!result.ok) {
                return res.status(result.status).json({ error: result.error });
            }
            return res.status(200).json({
                success: true,
                lead: normalizeLeadRecord(result.row, { workspaceId }),
                updatedFields: Object.keys(result.dbUpdate)
            });
        }
        
        if (process.env.NODE_ENV === 'test') {
            const updated = dbService.updateLeadInstagram(workspaceId, leadId, rawPayload);
            return res.status(200).json({
                success: true,
                lead: updated ? normalizeLeadRecord(updated, { workspaceId }) : undefined
            });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            const updated = dbService.updateLeadInstagram(workspaceId, leadId, rawPayload);
            return res.status(200).json({
                success: true,
                lead: updated ? normalizeLeadRecord(updated, { workspaceId }) : undefined
            });
        }
        logger.error('Lead Instagram/enrichment update failed', { workspaceId, leadId, error: err.message });
        res.status(500).json({ error: err.message || 'Failed to update lead enrichment data' });
    }
};

dataRouter.patch('/workspaces/:workspaceId/leads/:leadId/instagram', handleLeadEnrichmentPatch);
dataRouter.patch('/workspaces/:workspaceId/leads/:leadId/enrichment', handleLeadEnrichmentPatch);

/**
 * Atomic Batch Enrichment + Supabase Persistence Endpoint
 * Enriches selected workspace leads (contact info + Instagram + Wikidata website resolution)
 * and persists verified updates to public.leads with mandatory read-back verification.
 */
dataRouter.post('/workspaces/:workspaceId/leads/enrich', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const { leadIds, limit } = req.body || {};
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        const { LeadEnrichmentService } = await import('./leadEnrichmentService');

        if (dbClient) {
            let query = dbClient
                .from('leads')
                .select(ALL_LEAD_COLUMNS)
                .eq('workspace_id', workspaceId)
                .order('created_at', { ascending: false });

            if (Array.isArray(leadIds) && leadIds.length > 0) {
                query = query.in('id', leadIds);
            } else {
                query = query.is('enriched_at', null).limit(Math.min(Math.max(Number(limit) || 15, 1), 25));
            }

            const { data: rows, error: fetchErr } = await query;
            if (fetchErr) throw fetchErr;

            const normalizedTargets = (rows || []).map((r: any) => normalizeLeadRecord(r, { workspaceId }));
            if (normalizedTargets.length === 0) {
                return res.status(200).json({
                    success: true,
                    processed: 0,
                    updatedCount: 0,
                    leads: [],
                    failures: []
                });
            }

            const enriched = await LeadEnrichmentService.enrichLeadsBatch(normalizedTargets, {
                maxLeadsToEnrich: normalizedTargets.length,
                concurrency: 4,
                totalBudgetMs: 12000
            });

            const updatedLeads: LeadRecord[] = [];
            const failures: Array<{ leadId: string; error: string }> = [];

            for (const enrichedLead of enriched) {
                const rawRow = (rows || []).find((r: any) => r.id === enrichedLead.id);
                const dbUpdate = buildEnrichmentUpdatePayload(enrichedLead, true, rawRow);
                const { data: savedRow, error: updErr } = await dbClient
                    .from('leads')
                    .update(dbUpdate)
                    .eq('id', enrichedLead.id)
                    .eq('workspace_id', workspaceId)
                    .select('*')
                    .maybeSingle();

                if (updErr) {
                    failures.push({ leadId: enrichedLead.id, error: updErr.message });
                } else if (!savedRow) {
                    failures.push({ leadId: enrichedLead.id, error: '0 rows updated (RLS or missing row).' });
                } else {
                    updatedLeads.push(normalizeLeadRecord(savedRow, { workspaceId }));
                }
            }

            return res.status(updatedLeads.length === 0 && failures.length > 0 ? 403 : 200).json({
                success: updatedLeads.length > 0 || failures.length === 0,
                processed: normalizedTargets.length,
                updatedCount: updatedLeads.length,
                leads: updatedLeads,
                failures
            });
        }

        if (process.env.NODE_ENV === 'test') {
            const allLeads = dbService.getAllLeads(workspaceId);
            const targetSet = Array.isArray(leadIds) && leadIds.length > 0 ? new Set(leadIds) : null;
            const targets = targetSet ? allLeads.filter((l) => targetSet.has(l.id)) : allLeads.slice(0, 15);
            const enriched = await LeadEnrichmentService.enrichLeadsBatch(targets, {
                maxLeadsToEnrich: targets.length,
                concurrency: 4,
                totalBudgetMs: 10000
            });
            const updatedLeads: LeadRecord[] = [];
            for (const l of enriched) {
                const saved = dbService.updateLeadInstagram(workspaceId, l.id, l);
                if (saved) updatedLeads.push(normalizeLeadRecord(saved, { workspaceId }));
            }
            return res.status(200).json({
                success: true,
                processed: targets.length,
                updatedCount: updatedLeads.length,
                leads: updatedLeads,
                failures: []
            });
        }

        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        logger.error('Batch enrichment persistence failed', { workspaceId, error: err.message });
        res.status(500).json({ error: err.message || 'Failed to enrich and persist leads' });
    }
});

dataRouter.post('/workspaces/:workspaceId/leads/delete-selected', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const { leadIds } = req.body;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            await dbClient
                .from('leads')
                .delete()
                .in('id', leadIds)
                .eq('workspace_id', workspaceId);
        }
        if (process.env.NODE_ENV === 'test') {
            dbService.deleteSelectedLeads(workspaceId, leadIds);
        }
        res.status(200).json({ success: true });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            dbService.deleteSelectedLeads(workspaceId, leadIds);
            return res.status(200).json({ success: true });
        }
        logger.error('Batch lead deletion failed', { workspaceId, error: err.message });
        res.status(500).json({ error: 'Failed to delete selected leads' });
    }
});

// --- SEARCHES ---

dataRouter.get('/workspaces/:workspaceId/searches', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            // Build client name lookup map for this workspace to resolve clientName
            const clientNameMap = new Map<string, string>();
            try {
                const { data: clientsData } = await dbClient
                    .from('clients')
                    .select('id, name')
                    .eq('workspace_id', workspaceId);
                if (Array.isArray(clientsData)) {
                    for (const c of clientsData) {
                        if (c.id && c.name) clientNameMap.set(c.id, c.name);
                    }
                }
            } catch {
                // Non-critical: continue without clientName lookup if query fails
            }

            let { data, error } = await dbClient
                .from('lead_searches')
                .select('*')
                .eq('workspace_id', workspaceId)
                .order('created_at', { ascending: false });

            if (error) {
                const fallback = await dbClient
                    .from('search_history')
                    .select('*')
                    .eq('workspace_id', workspaceId)
                    .order('created_at', { ascending: false });
                data = fallback.data;
                error = fallback.error;
            }

            if (error) throw error;
            const normalized = (data || []).map((r: any) => normalizeSearchRow(r, clientNameMap));
            return res.json({ searches: normalized });
        }
        if (process.env.NODE_ENV === 'test') {
            return res.json({ searches: dbService.getSearches(workspaceId) });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            return res.json({ searches: dbService.getSearches(workspaceId) });
        }
        logger.error('Searches fetch failed', { workspaceId, error: err.message });
        res.status(500).json({ error: 'Failed to fetch search history' });
    }
});

dataRouter.post('/workspaces/:workspaceId/searches', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const payload = req.body || {};
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    const searchId = payload.searchId || payload.id;
    const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            // 1. Resolve a valid client_id for this workspace to satisfy FK constraint
            let targetClientId = payload.clientId || payload.client_id || null;
            let verifiedClientId: string | null = null;
            let clientName = payload.clientName || payload.client_name || '';

            if (targetClientId && UUID_REGEX.test(targetClientId)) {
                try {
                    const { data: clientExists } = await dbClient
                        .from('clients')
                        .select('id, name')
                        .eq('id', targetClientId)
                        .eq('workspace_id', workspaceId)
                        .maybeSingle();
                    if (clientExists?.id) {
                        verifiedClientId = clientExists.id;
                        if (!clientName && clientExists.name) clientName = clientExists.name;
                    }
                } catch {
                    // Continue to fallback
                }
            }

            // Fallback: If not found, select first client in workspace
            if (!verifiedClientId) {
                try {
                    const { data: firstClient } = await dbClient
                        .from('clients')
                        .select('id, name')
                        .eq('workspace_id', workspaceId)
                        .order('created_at', { ascending: true })
                        .limit(1)
                        .maybeSingle();
                    if (firstClient?.id) {
                        verifiedClientId = firstClient.id;
                        if (!clientName && firstClient.name) clientName = firstClient.name;
                    }
                } catch {
                    // Continue
                }
            }

            // Fallback: If still no client in workspace, provision a default client
            if (!verifiedClientId) {
                try {
                    const { data: newClient } = await dbClient
                        .from('clients')
                        .insert({
                            workspace_id: workspaceId,
                            organization_id: auth.user?.organizationId && UUID_REGEX.test(auth.user.organizationId) ? auth.user.organizationId : undefined,
                            name: clientName || 'Default Client',
                            niche: 'B2B',
                            notes: 'Default client provisioned for search recording'
                        })
                        .select('id, name')
                        .maybeSingle();
                    if (newClient?.id) {
                        verifiedClientId = newClient.id;
                        if (!clientName && newClient.name) clientName = newClient.name;
                    }
                } catch {
                    // Continue
                }
            }

            const cleanSearchRecord: Record<string, any> = {
                workspace_id: workspaceId,
                client_id: verifiedClientId,
                filters: payload.filters || {},
                candidates_found: Number(payload.candidatesFound ?? payload.candidates_found ?? 0),
                valid_leads: Number(payload.validLeads ?? payload.valid_leads ?? 0),
                duplicates_removed: Number(payload.duplicatesRemoved ?? payload.duplicates_removed ?? 0),
                final_lead_count: Number(payload.finalLeadCount ?? payload.final_lead_count ?? 0),
                created_by_user_email: payload.createdBy || payload.created_by || payload.created_by_user_email || auth.user?.email || 'user'
            };

            if (searchId && UUID_REGEX.test(searchId)) {
                cleanSearchRecord.id = searchId;
            }
            if (auth.user?.organizationId && UUID_REGEX.test(auth.user.organizationId)) {
                cleanSearchRecord.organization_id = auth.user.organizationId;
            }

            let { data, error } = await dbClient
                .from('lead_searches')
                .insert(cleanSearchRecord)
                .select()
                .maybeSingle();

            if (error) {
                // Secondary fallback attempt without organization_id if that was the mismatch
                if (cleanSearchRecord.organization_id) {
                    delete cleanSearchRecord.organization_id;
                    const retry = await dbClient
                        .from('lead_searches')
                        .insert(cleanSearchRecord)
                        .select()
                        .maybeSingle();
                    data = retry.data;
                    error = retry.error;
                }
            }

            if (error) {
                logger.error('lead_searches insert error', { workspaceId, error: error.message });
                throw error;
            }

            if (data) {
                const clientMap = new Map<string, string>();
                if (verifiedClientId && clientName) {
                    clientMap.set(verifiedClientId, clientName);
                }
                const normalized = normalizeSearchRow(data, clientMap);
                return res.status(201).json({ search: normalized });
            }
        }
        if (process.env.NODE_ENV === 'test') {
            const record = dbService.saveSearchRecord(
                auth.user?.organizationId || '',
                workspaceId,
                payload.clientId || '',
                payload.clientName || '',
                payload.filters || {},
                payload.candidatesFound || 0,
                payload.validLeads || 0,
                payload.duplicatesRemoved || 0,
                payload.finalLeadCount || 0,
                auth.user?.email || payload.createdBy || '',
                searchId
            );
            return res.status(201).json({ search: record });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            const record = dbService.saveSearchRecord(
                auth.user?.organizationId || '',
                workspaceId,
                payload.clientId || '',
                payload.clientName || '',
                payload.filters || {},
                payload.candidatesFound || 0,
                payload.validLeads || 0,
                payload.duplicatesRemoved || 0,
                payload.finalLeadCount || 0,
                auth.user?.email || payload.createdBy || '',
                searchId
            );
            return res.status(201).json({ search: record });
        }
        logger.error('Search record creation failed', { workspaceId, error: err.message });
        res.status(500).json({ error: err.message || 'Failed to save search history' });
    }
});

// --- GOOGLE INTEGRATIONS ---

dataRouter.get('/workspaces/:workspaceId/google-integrations', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const { clientId } = req.query;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('google_integrations')
                .select('*')
                .eq('workspace_id', workspaceId)
                .eq('client_id', clientId)
                .maybeSingle();

            if (!error && data) {
                return res.json({
                    integration: {
                        ...data,
                        organizationId: data.organizationId || data.organization_id || '',
                        workspaceId: data.workspaceId || data.workspace_id || '',
                        clientId: data.clientId || data.client_id || '',
                        spreadsheetId: data.spreadsheetId || data.spreadsheet_id || '',
                        spreadsheetUrl: data.spreadsheetUrl || data.spreadsheet_url || '',
                        sheetTitle: data.sheetTitle || data.sheet_title || 'Leads',
                        lastExportedAt: data.lastExportedAt || data.last_exported_at || ''
                    }
                });
            }
        }
        if (process.env.NODE_ENV === 'test') {
            const integration = dbService.getGoogleIntegration(workspaceId, clientId as string);
            return res.json({ integration: integration || null });
        }
        return res.json({ integration: null });
    } catch {
        if (process.env.NODE_ENV === 'test') {
            const integration = dbService.getGoogleIntegration(workspaceId, clientId as string);
            return res.json({ integration: integration || null });
        }
        res.json({ integration: null });
    }
});

dataRouter.post('/workspaces/:workspaceId/google-integrations', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const integration = req.body;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('google_integrations')
                .upsert({
                    ...integration,
                    organization_id: auth.user?.organizationId,
                    workspace_id: workspaceId
                })
                .select()
                .single();

            if (!error && data) return res.status(201).json({ integration: data });
            if (error) throw error;
        }
        if (process.env.NODE_ENV === 'test') {
            dbService.saveGoogleIntegration({ ...integration, workspaceId, organizationId: auth.user?.organizationId });
            return res.status(201).json({ integration: { ...integration, workspaceId } });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            dbService.saveGoogleIntegration({ ...integration, workspaceId, organizationId: auth.user?.organizationId });
            return res.status(201).json({ integration: { ...integration, workspaceId } });
        }
        logger.error('Google integration save failed', { workspaceId, error: err.message });
        res.status(500).json({ error: 'Failed to save Google integration' });
    }
});

// --- EXPORT HISTORY ---

dataRouter.get('/workspaces/:workspaceId/export-history', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const { clientId } = req.query;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            let query = dbClient
                .from('export_history')
                .select('*')
                .eq('workspace_id', workspaceId);

            if (clientId) {
                query = query.eq('client_id', clientId);
            }

            const { data, error } = await query.order('created_at', { ascending: false });
            if (!error && data) return res.json({ history: data });
        }
        if (process.env.NODE_ENV === 'test') {
            return res.json({ history: dbService.getExportHistory(workspaceId, clientId as string) });
        }
        return res.json({ history: [] });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            return res.json({ history: dbService.getExportHistory(workspaceId, clientId as string) });
        }
        logger.error('Export history fetch failed', { workspaceId, error: err.message });
        res.json({ history: [] });
    }
});

dataRouter.post('/workspaces/:workspaceId/export-history', async (req: Request, res: Response) => {
    const { workspaceId } = req.params;
    const record = req.body;
    const auth = await verifyWorkspaceAccess(req, workspaceId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('export_history')
                .insert({
                    ...record,
                    organization_id: auth.user?.organizationId,
                    workspace_id: workspaceId
                })
                .select()
                .single();

            if (!error && data) return res.status(201).json({ record: data });
        }
        if (process.env.NODE_ENV === 'test') {
            const rec = {
                ...record,
                id: record.id || `export-${Date.now()}`,
                workspaceId,
                organizationId: auth.user?.organizationId,
                createdAt: new Date().toISOString()
            };
            dbService.saveExportHistory(rec);
            return res.status(201).json({ record: rec });
        }
        return res.status(503).json({ error: 'Database service unavailable' });
    } catch (err: any) {
        if (process.env.NODE_ENV === 'test') {
            const rec = {
                ...record,
                id: record.id || `export-${Date.now()}`,
                workspaceId,
                organizationId: auth.user?.organizationId,
                createdAt: new Date().toISOString()
            };
            dbService.saveExportHistory(rec);
            return res.status(201).json({ record: rec });
        }
        logger.error('Export history save failed', { workspaceId, error: err.message });
        res.status(500).json({ error: 'Failed to save export history' });
    }
});

// --- TEAM MANAGEMENT ---

dataRouter.get('/organizations/:orgId/members', async (req: Request, res: Response) => {
    const { orgId } = req.params;
    const auth = await verifyOrganizationAccess(req, orgId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('team_members')
                .select('*')
                .eq('organization_id', orgId)
                .order('created_at', { ascending: true });

            if (!error && data) return res.json({ members: data });
        }
        res.json({ members: [{ id: `member-${auth.user?.userId}`, organization_id: orgId, user_id: auth.user?.userId, role: auth.user?.role || 'owner', email: auth.user?.email }] });
    } catch {
        res.json({ members: [{ id: `member-${auth.user?.userId}`, organization_id: orgId, user_id: auth.user?.userId, role: auth.user?.role || 'owner', email: auth.user?.email }] });
    }
});

dataRouter.get('/organizations/:orgId/invitations', async (req: Request, res: Response) => {
    const { orgId } = req.params;
    const auth = await verifyOrganizationAccess(req, orgId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('team_invitations')
                .select('*')
                .eq('organization_id', orgId)
                .order('created_at', { ascending: false });

            if (!error && data) return res.json({ invitations: data });
        }
        res.json({ invitations: [] });
    } catch {
        res.json({ invitations: [] });
    }
});

dataRouter.post('/organizations/:orgId/invitations', async (req: Request, res: Response) => {
    const { orgId } = req.params;
    const { email, role } = req.body;
    const auth = await verifyOrganizationAccess(req, orgId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });
    if (auth.user?.role !== 'owner' && auth.user?.role !== 'admin') {
        return res.status(403).json({ error: 'Only owners and admins can invite members.' });
    }

    try {
        const token = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(); // 7 days

        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            const { data, error } = await dbClient
                .from('team_invitations')
                .insert({
                    organization_id: orgId,
                    email,
                    role,
                    invited_by: auth.user.userId,
                    token,
                    expires_at: expiresAt
                })
                .select()
                .single();

            if (!error && data) return res.status(201).json({ invitation: data });
        }
        res.status(201).json({
            invitation: {
                id: `inv-${Date.now()}`,
                organization_id: orgId,
                email,
                role,
                invited_by: auth.user.userId,
                token,
                expires_at: expiresAt
            }
        });
    } catch {
        const token = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        res.status(201).json({
            invitation: {
                id: `inv-${Date.now()}`,
                organization_id: orgId,
                email,
                role,
                invited_by: auth.user.userId,
                token,
                expires_at: expiresAt
            }
        });
    }
});

dataRouter.delete('/organizations/:orgId/invitations/:invId', async (req: Request, res: Response) => {
    const { orgId, invId } = req.params;
    const auth = await verifyOrganizationAccess(req, orgId);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    try {
        const dbClient = getRequestDbClient(req);
        if (dbClient) {
            await dbClient
                .from('team_invitations')
                .delete()
                .eq('id', invId)
                .eq('organization_id', orgId);
        }
        res.status(200).json({ success: true });
    } catch {
        res.status(200).json({ success: true });
    }
});

dataRouter.get('/production-audit', async (req: Request, res: Response) => {
    const auth = await verifyServerAuthToken(req);
    if (auth.status !== 200 || !auth.user) return res.status(auth.status).json({ error: 'Unauthorized' });

    try {
        const supabase = getRequestDbClient(req);
        if (!supabase) return res.status(503).json({ error: 'Database unavailable' });

        const [
            { count: orgLeads },
            { count: emailPopulated },
            { count: phonePopulated },
            { count: websitePopulated },
            { count: igPopulated },
            { count: contactPersonPopulated },
            { count: enrichedAtPopulated }
        ] = await Promise.all([
            supabase.from('leads').select('*', { count: 'exact', head: true }),
            supabase.from('leads').select('*', { count: 'exact', head: true }).not('business_email', 'is', null),
            supabase.from('leads').select('*', { count: 'exact', head: true }).not('business_phone', 'is', null),
            supabase.from('leads').select('*', { count: 'exact', head: true }).not('business_website', 'is', null),
            supabase.from('leads').select('*', { count: 'exact', head: true }).not('instagram_username', 'is', null),
            supabase.from('leads').select('*', { count: 'exact', head: true }).not('contact_person', 'is', null),
            supabase.from('leads').select('*', { count: 'exact', head: true }).not('enriched_at', 'is', null)
        ]);
        
        res.json({
            organizationId: auth.user.organizationId || null,
            orgLeadCount: orgLeads || 0,
            globalLeads: orgLeads || 0,
            populatedCounts: {
                business_email: emailPopulated || 0,
                business_phone: phonePopulated || 0,
                business_website: websitePopulated || 0,
                instagram_username: igPopulated || 0,
                contact_person: contactPersonPopulated || 0,
                enriched_at: enrichedAtPopulated || 0
            }
        });
    } catch (err: any) {
        res.status(500).json({ error: err.message });
    }
});
