import React, { useState, useEffect } from 'react';
import { Organization, TeamMember, TeamInvitation } from '../types';
import { SupabaseDataService } from '../services/supabaseDataService';
import { Users, UserPlus, Shield, Mail, Trash2, Clock, CheckCircle2, AlertCircle, ShieldCheck } from 'lucide-react';
import { formatUserFriendlyError } from '../utils/errorMessages';

interface TeamManagementViewProps {
  organization: Organization | null;
  currentUser: any;
  embedded?: boolean;
}

export const TeamManagementView: React.FC<TeamManagementViewProps> = ({
  organization,
  embedded = false
}) => {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [invitations, setInvitations] = useState<TeamInvitation[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member'>('member');
  const [isInviting, setIsInviting] = useState(false);
  const [inviteSuccess, setInviteSuccess] = useState(false);

  useEffect(() => {
    if (organization) {
      loadTeamData();
    } else {
      setIsLoading(false);
    }
  }, [organization?.id]);

  const loadTeamData = async () => {
    if (!organization) return;
    setIsLoading(true);
    setError(null);
    try {
      const [membersData, invitationsData] = await Promise.all([
        SupabaseDataService.getTeamMembers(organization.id),
        SupabaseDataService.getTeamInvitations(organization.id)
      ]);
      setMembers(membersData);
      setInvitations(invitationsData);
    } catch (err: any) {
      setError(formatUserFriendlyError(err, 'Failed to load team members.'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization || !inviteEmail.trim()) return;

    setIsInviting(true);
    setInviteSuccess(false);
    setError(null);

    try {
      await SupabaseDataService.inviteTeamMember(organization.id, inviteEmail.trim(), inviteRole);
      setInviteEmail('');
      setInviteSuccess(true);
      await loadTeamData();
      setTimeout(() => setInviteSuccess(false), 3000);
    } catch (err: any) {
      setError(formatUserFriendlyError(err, 'Could not send invitation.'));
    } finally {
      setIsInviting(false);
    }
  };

  const handleRevokeInvitation = async (invId: string) => {
    if (!organization) return;
    try {
      await SupabaseDataService.revokeInvitation(organization.id, invId);
      await loadTeamData();
    } catch (err: any) {
      setError(formatUserFriendlyError(err, 'Could not revoke invitation.'));
    }
  };

  if (!organization) {
    return (
      <div className="p-8 text-center bg-white rounded-2xl border border-slate-200">
        <AlertCircle className="w-10 h-10 text-amber-500 mx-auto mb-3" />
        <h2 className="text-lg font-bold text-slate-900">Organization Not Ready</h2>
        <p className="text-xs text-slate-500 mt-1">Select or create a workspace to manage team members.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {!embedded && (
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Team Members</h1>
          <p className="text-sm text-slate-500 mt-1">
            Invite colleagues to collaborate inside your organization and manage access roles.
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-1 space-y-5">
          <div className="bg-white p-6 rounded-2xl border border-slate-200">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2 mb-4">
              <UserPlus className="w-4 h-4 text-blue-600" /> Invite Team Member
            </h2>

            <form onSubmit={handleSendInvite} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Work Email Address
                </label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-3.5 h-4 w-4 text-slate-400" />
                  <input
                    type="email"
                    required
                    placeholder="colleague@company.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    className="w-full min-h-[44px] pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Role Permission
                </label>
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as any)}
                  className="w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                >
                  <option value="member">Member (Search & manage leads)</option>
                  <option value="admin">Admin (Manage team & workspace settings)</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={isInviting}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-sm py-2.5 px-4 rounded-xl transition-colors cursor-pointer"
              >
                {isInviting ? 'Sending...' : 'Send Invitation'}
              </button>

              {inviteSuccess && (
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 bg-emerald-50 p-3 rounded-xl border border-emerald-200">
                  <CheckCircle2 className="w-4 h-4 shrink-0" /> Invitation sent!
                </div>
              )}

              {error && (
                <div className="flex items-center gap-2 text-xs font-medium text-red-700 bg-red-50 p-3 rounded-xl border border-red-200">
                  <AlertCircle className="w-4 h-4 shrink-0" /> {error}
                </div>
              )}
            </form>
          </div>

          <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200">
            <h3 className="text-xs font-bold text-slate-900 flex items-center gap-2 mb-1.5">
              <ShieldCheck className="w-4 h-4 text-blue-600" /> Workspace Isolation
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Team members can only view and export clients inside organizations they are invited to join.
            </p>
          </div>
        </div>

        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-600" /> Active Members
              </h2>
              <span className="text-xs font-semibold text-slate-600 tabular-nums">
                {members.length} member{members.length === 1 ? '' : 's'}
              </span>
            </div>

            {isLoading ? (
              <div className="p-10 flex justify-center">
                <div className="w-7 h-7 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 font-semibold uppercase tracking-wider border-b border-slate-200">
                    <tr>
                      <th className="px-5 py-3">Member</th>
                      <th className="px-5 py-3">Role</th>
                      <th className="px-5 py-3">Joined</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {members.map((member) => (
                      <tr key={member.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 bg-slate-100 rounded-full flex items-center justify-center font-semibold text-slate-600 text-xs uppercase shrink-0">
                              {member.email?.charAt(0) || 'U'}
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-slate-900 truncate">{member.email || 'Team User'}</p>
                              {member.fullName && (
                                <p className="text-[11px] text-slate-500 truncate">{member.fullName}</p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold uppercase ${
                              member.role === 'owner'
                                ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                : member.role === 'admin'
                                  ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                  : 'bg-slate-100 text-slate-700 border border-slate-200'
                            }`}
                          >
                            <Shield className="w-3 h-3" /> {member.role}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-slate-500 tabular-nums">
                          {new Date(member.createdAt).toLocaleDateString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {invitations.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="p-5 border-b border-slate-200 bg-amber-50/50">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-600" /> Pending Invitations
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 font-semibold uppercase tracking-wider border-b border-slate-200">
                    <tr>
                      <th className="px-5 py-3">Email</th>
                      <th className="px-5 py-3">Role</th>
                      <th className="px-5 py-3">Expires</th>
                      <th className="px-5 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invitations.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 font-semibold text-slate-900">{inv.email}</td>
                        <td className="px-5 py-3.5 capitalize text-slate-700">{inv.role}</td>
                        <td className="px-5 py-3.5 text-slate-500 tabular-nums">
                          {new Date(inv.expiresAt).toLocaleDateString()}
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => handleRevokeInvitation(inv.id)}
                            className="text-red-600 hover:text-red-800 p-2 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                            title="Revoke invitation"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
