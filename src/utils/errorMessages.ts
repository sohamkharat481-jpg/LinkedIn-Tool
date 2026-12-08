/**
 * Translates technical HTTP, authentication, provider, and persistence errors
 * into clear, actionable, plain-English messages for customers.
 */
export function formatUserFriendlyError(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const raw =
    typeof err === 'string'
      ? err
      : (err as any)?.message || (err as any)?.error || fallback;

  const message = String(raw || '').trim();
  if (!message) return fallback;
  const lower = message.toLowerCase();

  // Authentication & session errors
  if (lower.includes('invalid login credentials') || lower.includes('invalid_credentials')) {
    return 'Incorrect email or password. Double-check your credentials or click "Forgot password?" to reset.';
  }
  if (lower.includes('email not confirmed') || lower.includes('email_not_confirmed')) {
    return 'Your email address is not confirmed yet. Check your inbox or click "Resend Confirmation Email".';
  }
  if (lower.includes('missing authorization') || lower.includes('401') || lower.includes('expired token') || lower.includes('authentication required')) {
    return 'Your sign-in session expired or needs refreshing. Please sign in again to continue.';
  }
  if (lower.includes('access denied') || lower.includes('403') || lower.includes('forbidden')) {
    return 'You do not have permission to perform that action in this workspace.';
  }

  // Network / timeout errors
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network request failed')) {
    return 'Unable to reach the server right now. Check your internet connection and try again.';
  }
  if (lower.includes('timed out') || lower.includes('timeout') || lower.includes('504') || lower.includes('aborterror')) {
    return 'The search took too long to respond. Try narrowing your city or industry filters and running again.';
  }

  // Google Sheets / OAuth
  if (lower.includes('google oauth') || lower.includes('insufficient authentication scopes') || lower.includes('spreadsheet')) {
    return 'Google Sheets permission needs to be refreshed. Reconnect your Google account and try exporting again.';
  }
  if (lower.includes('zero leads')) {
    return 'There are no eligible leads in this selection to export yet.';
  }

  // Schema / database service errors
  if (lower.includes('database service unavailable') || lower.includes('503')) {
    return 'Your database connection is temporarily unavailable. Wait a moment and refresh, or check Settings > Connected Services.';
  }
  if (lower.includes('rate limit') || lower.includes('429')) {
    return 'Too many requests were sent in a short time. Wait a few seconds before trying again.';
  }

  // Strip raw technical prefixes like "HTTP 502:" or stack hints if overly noisy
  const cleaned = message
    .replace(/^API returned status \d+:\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim();

  return cleaned || fallback;
}
