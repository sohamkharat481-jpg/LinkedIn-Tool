# Vercel Deployment Guide

This guide details how to deploy the **LinkedIn Lead Finder** full-stack application (Express backend serverless functions + React Vite frontend) to **Vercel** with zero billing required.

---

## 1. Prerequisites

1. A free [Vercel](https://vercel.com/) account.
2. The GitHub repository containing this codebase.
3. Your Supabase project URL and Anon Key.
4. Your LeadOcean API Key for real B2B people search.

---

## 2. Project Structure for Vercel

- **Frontend**: React + TypeScript + Vite built into `/dist`.
- **Backend**: `api/index.ts` is the single Vercel serverless function entry point. The production build bundles `src/server/lambda.ts` and its local TypeScript imports into `server-build/lambda.js`; Vercel traces that generated module into the function.
- **Routing**: `vercel.json` rewrites `/api` and `/api/*` to that function while preserving the original API path for Express. The function restores the path before Express routing; the SPA fallback excludes API paths and sends other client-side routes to the built `index.html`.

---

## 3. Step-by-Step Deployment Instructions

1. **Push your code to GitHub**:
   Ensure your latest repository commit includes `vercel.json`, `api/index.ts`, `src/server/lambda.ts`, and `package-lock.json`. `npm ci` installs the locked dependencies; the build creates the API bundle and Vite builds the frontend into `dist/`.

2. **Import Project into Vercel**:
   - Go to the [Vercel Dashboard](https://vercel.com/dashboard).
   - Click **Add New...** -> **Project**.
   - Import your GitHub repository.

3. **Configure Build Settings**:
   - **Framework Preset**: Vite
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
   - **Install Command**: `npm ci --include=dev` (also set in `vercel.json` so Vite, TypeScript, and esbuild are available during build; `package-lock.json` is authoritative)

4. **Configure Environment Variables**:
   In the Vercel project settings under **Environment Variables** (Select Target: **Production**):
   - `SUPABASE_URL`: `https://your-project.supabase.co`
   - `SUPABASE_ANON_KEY`: `your-supabase-anon-key`
   - `SUPABASE_SERVICE_ROLE_KEY`: `your-supabase-service-role-key` (server-side only)
   - `ENCRYPTION_KEY`: 32-character AES-256-GCM secret key used for Google OAuth token encryption
   - `SALESPILOT_MAPS_API_URL` & `SALESPILOT_MAPS_API_KEY`: SalesPilot Maps API endpoint and server-side key
   - `GOOGLE_MAPS_API_KEY`: Google Maps Places API key (server-side only)
   - `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET`: Google OAuth credentials for Google Sheets export
   - `VITE_SUPABASE_URL`: `https://your-project.supabase.co`
   - `VITE_SUPABASE_ANON_KEY`: `your-supabase-anon-key`

5. **Deploy**:
   - Click **Deploy**. Vercel will build the frontend assets and deploy the serverless backend functions automatically.

---

## 4. Lead Discovery & Public Instagram Identification

The application discovers leads via **SalesPilot Maps**, **Google Maps Places**, and **Wikidata SPARQL**, then enriches business profiles directly from public websites (`/contact`, `/about`, JSON-LD `sameAs`, OpenGraph `<meta>` tags, and public social links) as well as Wikidata (`P2003`) to extract public Instagram usernames/handles and canonical profile URLs (`https://www.instagram.com/<handle>/`). No Meta Graph API tokens or follower-count retrieval are required.

---

## 5. Verification

Once deployed, verify your production deployment at your assigned Vercel domain (`https://your-project.vercel.app`):
- `GET /api/health` -> Returns service status (`ok`).
- `GET /api/supabase-status` -> Verifies Supabase connection, database query, and RLS persistence.
- `GET /api/provider-status?type=serper` -> Reports the selected provider configuration without exposing its key.
- `POST /api/provider-status/test` -> Executes a live test against the server-configured provider.
