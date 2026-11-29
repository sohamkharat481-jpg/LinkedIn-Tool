import { BuildVersionInfo } from '../types';

export const APP_BUILD_TAG = '2026.11.29-enrichment-diag.2';
export const APP_PACKAGE_VERSION = '1.0.0';

/**
 * Returns safe, non-secret build and Vercel deployment version metadata.
 * Never reads or exposes API keys, tokens, or secrets.
 */
export function getServerBuildVersionInfo(): BuildVersionInfo {
  const commitSha =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GIT_COMMIT_SHA ||
    process.env.COMMIT_SHA ||
    null;

  return {
    appVersion: APP_PACKAGE_VERSION,
    buildTag: APP_BUILD_TAG,
    commitSha,
    commitShortSha: commitSha ? commitSha.slice(0, 7) : null,
    gitRef: process.env.VERCEL_GIT_COMMIT_REF || null,
    deploymentId: process.env.VERCEL_DEPLOYMENT_ID || null,
    environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'development',
    runtime: process.env.VERCEL ? 'Vercel Serverless' : 'Node.js Server',
    timestamp: new Date().toISOString()
  };
}

/**
 * Returns safe, non-secret client bundle version metadata for UI alignment checks.
 */
export function getClientBuildVersionInfo(): {
  appVersion: string;
  buildTag: string;
  commitShortSha: string | null;
} {
  let rawSha = '';
  try {
    rawSha = ((import.meta as any)?.env?.VITE_GIT_COMMIT_SHA as string) || '';
  } catch {
    rawSha = '';
  }
  const cleanSha = rawSha.trim() || null;
  return {
    appVersion: APP_PACKAGE_VERSION,
    buildTag: APP_BUILD_TAG,
    commitShortSha: cleanSha ? cleanSha.slice(0, 7) : null
  };
}
