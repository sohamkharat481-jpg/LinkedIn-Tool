import dotenv from 'dotenv';
dotenv.config();

// Purge placeholder variables if present in process.env so they never mask configured credentials
if (process.env.SUPABASE_URL?.includes('your-project') || process.env.SUPABASE_URL?.includes('placeholder')) {
  delete process.env.SUPABASE_URL;
}
if (process.env.VITE_SUPABASE_URL?.includes('your-project') || process.env.VITE_SUPABASE_URL?.includes('placeholder')) {
  delete process.env.VITE_SUPABASE_URL;
}
if (process.env.SUPABASE_ANON_KEY?.startsWith('your-') || process.env.SUPABASE_ANON_KEY?.includes('placeholder')) {
  delete process.env.SUPABASE_ANON_KEY;
}
if (process.env.VITE_SUPABASE_ANON_KEY?.startsWith('your-') || process.env.VITE_SUPABASE_ANON_KEY?.includes('placeholder')) {
  delete process.env.VITE_SUPABASE_ANON_KEY;
}
let purgedIgPlaceholder = false;
for (const igEnvKey of [
  'INSTAGRAM_ACCESS_TOKEN',
  'META_INSTAGRAM_ACCESS_TOKEN',
  'INSTAGRAM_BUSINESS_ACCOUNT_ID',
  'META_IG_USER_ID',
  'INSTAGRAM_USER_ID'
] as const) {
  const val = process.env[igEnvKey]?.trim();
  if (val && /^(?:your[-_]|placeholder|changeme|replace[-_]|example[-_]|dummy[-_]|<.+>)/i.test(val)) {
    delete process.env[igEnvKey];
    purgedIgPlaceholder = true;
  }
}
if (purgedIgPlaceholder && process.env.INSTAGRAM_GRAPH_API_VERSION?.trim() === 'v25.0') {
  delete process.env.INSTAGRAM_GRAPH_API_VERSION;
}

import express from 'express';
import { apiRouter } from './apiHandler';
import { getServerBuildVersionInfo } from '../shared/buildInfo';

const app = express();

app.set('trust proxy', 1);

app.use(express.json({ limit: '5mb' }));

// CORS Middleware for Vercel serverless environment
app.use((req, res, next) => {
  const origin = req.headers.origin || '*';
  res.header('Access-Control-Allow-Origin', origin);
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header(
    'Access-Control-Allow-Headers',
    'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Provider-Api-Key, X-Provider-Engine-Id, X-Goog-Api-Key, X-Organization-Id, X-Workspace-Id'
  );
  res.header('Access-Control-Allow-Credentials', 'true');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// 1. Isolated Health check endpoints
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'LinkedIn Lead Finder API',
    version: getServerBuildVersionInfo(),
    timestamp: new Date().toISOString()
  });
});

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'LinkedIn Lead Finder API',
    version: getServerBuildVersionInfo(),
    timestamp: new Date().toISOString()
  });
});



// Mount apiRouter
app.use('/api', apiRouter);
app.use('/', apiRouter);

// 404 fallback for unmatched API routes returning JSON
app.use((req, res) => {
  res.status(404).json({ error: 'API endpoint not found', path: req.url });
});

// Global JSON error handling middleware preventing plain text/HTML error responses
app.use((err: any, req: any, res: any, _next: any) => {
  console.error('Unhandled serverless error:', err);
  if (!res.headersSent) {
    res.status(err.status || 500).json({
      error: err.message || 'A server error occurred.',
      path: req.url
    });
  }
});

export default app;
