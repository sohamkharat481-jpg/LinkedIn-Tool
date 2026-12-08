import React, { useState, useEffect } from 'react';
import { supabase } from '../services/supabase';
import { supabaseSignIn, supabaseSignUp, resetPassword, updateUserPassword, resendConfirmationEmail } from '../services/auth';
import { formatUserFriendlyError } from '../utils/errorMessages';
import { Database, ShieldCheck, Zap, Users, AlertCircle, CheckCircle2, Loader2, ArrowLeft, Mail, Lock, User } from 'lucide-react';

interface AuthPageProps {
  onSuccess: () => void;
}

type AuthView = 'sign_in' | 'sign_up' | 'forgot_password' | 'reset_password';

export const AuthPage: React.FC<AuthPageProps> = ({ onSuccess }) => {
  const [view, setView] = useState<AuthView>('sign_in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const hash = window.location.hash;
      const path = window.location.pathname;
      if (path === '/reset-password' || hash.includes('type=recovery')) {
        setView('reset_password');
      }
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    try {
      if (view === 'sign_in') {
        await supabaseSignIn(email.trim(), password);
        onSuccess();
      } else if (view === 'sign_up') {
        await supabaseSignUp(email, password, fullName);
        setSuccessMessage('Account created! Setting up your workspace...');
        onSuccess();
      } else if (view === 'forgot_password') {
        await resetPassword(email);
        setSuccessMessage('Password reset email sent. Check your inbox for instructions.');
      } else if (view === 'reset_password') {
        await updateUserPassword(password);
        setSuccessMessage('Your password has been updated.');
        setTimeout(() => {
          setView('sign_in');
          setSuccessMessage(null);
        }, 1800);
      }
    } catch (err: any) {
      setError(formatUserFriendlyError(err, 'An error occurred during authentication. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4 sm:p-6 font-sans">
      <div className="max-w-5xl w-full flex flex-col lg:flex-row bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {/* Left Side: Product Value & Trust */}
        <div className="lg:w-[46%] bg-slate-900 p-8 sm:p-10 text-white flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 mb-8">
              <div className="p-2.5 bg-blue-600 rounded-xl">
                <Database className="w-6 h-6 text-white" />
              </div>
              <span className="text-xl font-bold tracking-tight">LinkedIn Lead Finder</span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold leading-snug mb-4">
              Discover verified B2B prospects for every client.
            </h1>
            <p className="text-slate-300 text-sm leading-relaxed mb-8">
              Search companies and decision makers across public business directories, enrich verified work emails, phones, and social profiles, and organize outreach in one workspace.
            </p>

            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <div className="p-2 bg-slate-800 rounded-lg shrink-0">
                  <Zap className="w-4 h-4 text-blue-400" />
                </div>
                <div>
                  <h2 className="font-semibold text-sm text-white">Guided Lead Discovery</h2>
                  <p className="text-slate-400 text-xs mt-0.5 leading-relaxed">
                    Find companies by industry, role, location, or company website in seconds.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="p-2 bg-slate-800 rounded-lg shrink-0">
                  <Users className="w-4 h-4 text-emerald-400" />
                </div>
                <div>
                  <h2 className="font-semibold text-sm text-white">Client & Team Workspaces</h2>
                  <p className="text-slate-400 text-xs mt-0.5 leading-relaxed">
                    Separate lead pipelines cleanly per client with instant CSV & Google Sheets export.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="p-2 bg-slate-800 rounded-lg shrink-0">
                  <ShieldCheck className="w-4 h-4 text-sky-400" />
                </div>
                <div>
                  <h2 className="font-semibold text-sm text-white">Verified Workspace Security</h2>
                  <p className="text-slate-400 text-xs mt-0.5 leading-relaxed">
                    Workspace-level data isolation with role-based access control for your entire team.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-10 pt-5 border-t border-slate-800 text-slate-400 text-xs flex items-center justify-between">
            <span>© 2026 LinkedIn Lead Finder</span>
            <div className="flex gap-4">
              <a href="/privacy" className="hover:text-white transition-colors">Privacy Policy</a>
              <a href="/terms" className="hover:text-white transition-colors">Terms of Service</a>
            </div>
          </div>
        </div>

        {/* Right Side: Auth Form */}
        <div className="lg:w-[54%] p-6 sm:p-10 flex flex-col justify-center bg-white">
          <div className="max-w-md w-full mx-auto space-y-6">
            <div>
              <h2 className="text-2xl font-bold text-slate-900">
                {view === 'sign_in' && 'Sign in to your account'}
                {view === 'sign_up' && 'Create your account'}
                {view === 'forgot_password' && 'Reset your password'}
                {view === 'reset_password' && 'Choose a new password'}
              </h2>
              <p className="text-slate-500 text-sm mt-1">
                {view === 'sign_in' && 'Access your saved workspaces, client lead lists, and discovery tools.'}
                {view === 'sign_up' && 'Get started in minutes with guided workspace and client setup.'}
                {view === 'forgot_password' && 'Enter your email address and we will send password reset instructions.'}
                {view === 'reset_password' && 'Enter a new password for your account.'}
              </p>
            </div>

            {supabase ? (
              <div className="space-y-4">
                {error && (
                  <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2.5 text-red-800 text-sm">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <div className="leading-relaxed">{error}</div>
                  </div>
                )}

                {successMessage && (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-2.5 text-emerald-800 text-sm">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="leading-relaxed">{successMessage}</div>
                  </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                  {view === 'sign_up' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">Full Name</label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                        <input
                          type="text"
                          placeholder="Alex Morgan"
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                          required
                        />
                      </div>
                    </div>
                  )}

                  {(view === 'sign_in' || view === 'sign_up' || view === 'forgot_password') && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">Work Email</label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                        <input
                          type="email"
                          placeholder="you@company.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                          required
                        />
                      </div>
                    </div>
                  )}

                  {(view === 'sign_in' || view === 'sign_up' || view === 'reset_password') && (
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="block text-xs font-semibold text-slate-700">
                          {view === 'reset_password' ? 'New Password' : 'Password'}
                        </label>
                        {view === 'sign_in' && (
                          <button
                            type="button"
                            onClick={() => {
                              setView('forgot_password');
                              setError(null);
                              setSuccessMessage(null);
                            }}
                            className="text-xs font-medium text-blue-600 hover:text-blue-700 cursor-pointer"
                          >
                            Forgot password?
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                        <input
                          type="password"
                          placeholder="Minimum 6 characters"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                          required
                          minLength={6}
                        />
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full min-h-[44px] bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2.5 px-4 rounded-xl transition-colors text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" /> Please wait...
                      </>
                    ) : (
                      <>
                        {view === 'sign_in' && 'Sign In'}
                        {view === 'sign_up' && 'Create Free Account'}
                        {view === 'forgot_password' && 'Send Reset Instructions'}
                        {view === 'reset_password' && 'Save New Password'}
                      </>
                    )}
                  </button>
                </form>

                <div className="pt-4 text-center border-t border-slate-100">
                  {view === 'sign_in' && (
                    <div className="space-y-2.5">
                      <p className="text-sm text-slate-600">
                        New to LinkedIn Lead Finder?{' '}
                        <button
                          type="button"
                          onClick={() => {
                            setView('sign_up');
                            setError(null);
                            setSuccessMessage(null);
                          }}
                          className="font-semibold text-blue-600 hover:text-blue-700 cursor-pointer"
                        >
                          Create an account
                        </button>
                      </p>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!email || !email.includes('@')) {
                            setError('Enter your email address above first so we can resend your confirmation email.');
                            return;
                          }
                          setLoading(true);
                          setError(null);
                          setSuccessMessage(null);
                          try {
                            await resendConfirmationEmail(email);
                            setSuccessMessage('Confirmation email sent. Please check your inbox and spam folder.');
                          } catch (resendErr: any) {
                            setError(formatUserFriendlyError(resendErr, 'Could not resend confirmation email.'));
                          } finally {
                            setLoading(false);
                          }
                        }}
                        className="text-xs font-medium text-slate-500 hover:text-blue-600 underline cursor-pointer"
                      >
                        Resend confirmation email
                      </button>
                    </div>
                  )}

                  {view === 'sign_up' && (
                    <p className="text-sm text-slate-600">
                      Already have an account?{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setView('sign_in');
                          setError(null);
                          setSuccessMessage(null);
                        }}
                        className="font-semibold text-blue-600 hover:text-blue-700 cursor-pointer"
                      >
                        Sign in instead
                      </button>
                    </p>
                  )}

                  {(view === 'forgot_password' || view === 'reset_password') && (
                    <button
                      type="button"
                      onClick={() => {
                        setView('sign_in');
                        setError(null);
                        setSuccessMessage(null);
                      }}
                      className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      <ArrowLeft className="w-4 h-4" /> Back to sign in
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="p-6 bg-amber-50 border border-amber-200 rounded-xl text-center space-y-2">
                <AlertCircle className="w-6 h-6 text-amber-600 mx-auto" />
                <h3 className="font-semibold text-slate-900 text-sm">Authentication Service Not Configured</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Please check that your workspace authentication configuration is active before signing in.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
