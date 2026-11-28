import { getAuthToken } from './auth';

/**
 * Resolves the backend API base URL for client requests.
 * 
 * In production when the frontend and backend are hosted separately,
 * VITE_API_BASE_URL points to the user-controlled Cloud Run backend.
 * In local development or same-origin mode, it falls back to relative paths ('').
 */
export const getApiBaseUrl = (): string => {
  // Try Vite-specific environment access first
  try {
    // @ts-ignore
    if (typeof import.meta !== 'undefined' && import.meta.env) {
      // @ts-ignore
      const customUrl = import.meta.env.VITE_API_BASE_URL;
      if (customUrl && typeof customUrl === 'string' && customUrl.trim().length > 0) {
        return customUrl.trim().replace(/\/+$/, '');
      }
    }
  } catch (e) {
    // ignore
  }

  if (typeof window !== 'undefined') {
    const customUrl = (window as any).__VITE_API_BASE_URL__ || (window as any)?.__ENV__?.VITE_API_BASE_URL;
    if (customUrl && typeof customUrl === 'string' && customUrl.trim().length > 0) {
      return customUrl.trim().replace(/\/+$/, '');
    }
  }
  
  if (typeof process !== 'undefined' && process.env) {
    const customUrl = process.env.VITE_API_BASE_URL;
    if (customUrl && typeof customUrl === 'string' && customUrl.trim().length > 0) {
      return customUrl.trim().replace(/\/+$/, '');
    }
    // Fallback for test environments where fetch needs absolute URLs
    if (process.env.NODE_ENV === 'test') {
      return 'http://127.0.0.1:3000';
    }
  }
  return '';
};

/**
 * Builds the full API URL for a given endpoint.
 */
export const apiUrl = (endpoint: string): string => {
  const base = getApiBaseUrl();
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${base}${cleanEndpoint}`;
};

/**
 * Performs an authenticated API request using the currently logged-in
 * user's Supabase session bearer token.
 */
export const authenticatedFetch = async (
  endpoint: string,
  options: RequestInit = {}
): Promise<Response> => {
  const url = apiUrl(endpoint);
  const token = await getAuthToken();
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(url, {
    ...options,
    headers
  });
};
