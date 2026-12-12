# Briefly

Briefly is a personal URL shortener. Anyone can browse, create, edit, soft-delete, and restore public links without signing in. Signed-in users can also create and manage personalized (private) links and use AI slug suggestions. Deleted links go to a recoverable trash instead of being permanently removed, and every redirect increments a click counter atomically via a Postgres RPC.

Short links look like `https://<your-domain>/<slug>` and are served by a Vercel rewrite (see `vercel.json`) that maps `/:slug` to a redirect function.

## Architecture

| Layer | Location | Notes |
|-------|----------|-------|
| SPA | repo root | Vite + React 19 (`App.tsx`, `components/`, `hooks/`, `services/`, `context/`), styled with Tailwind CSS |
| API | `api/` | Vercel serverless functions sharing a `withApi` wrapper (`api/_lib/`) that handles Clerk auth, validation errors, and JSON responses |
| Database | Supabase Postgres | Schema in `migration.sql` and `migration_v2.sql`, including the `increment_clicks` RPC used by the redirect function |
| Shared rules | `lib/` | `lib/slug.ts` (3 to 50 chars, `[a-zA-Z0-9_-]`, reserved prefix check, server slug generation) and `lib/url.ts` (`http:` / `https:` check) |

The `/api/*` routes run as serverless functions; everything else serves the SPA.

## API surface

| Endpoint | Method | Auth | Purpose |
|----------|--------|------|---------|
| `/api/links` | GET | Public for public feed/trash; sign-in required for personalized links | List links (`?type=public\|personalized`, `?trash=true`) |
| `/api/links` | POST | Public for public links; Clerk session required for personalized links | Create a link; slug is generated server-side when omitted |
| `/api/links` | PUT | Public for public links; owner Clerk session required for personalized links | Update a link (also restores from trash via `isDeleted: false`) |
| `/api/links?id=...` | DELETE | Public for public links; owner Clerk session required for personalized links | Soft-delete a link to trash |
| `/api/redirect?slug=...` | GET | Public | Resolves a slug, increments its click count atomically, redirects |
| `/api/suggest-slug` | POST | Clerk session required | AI slug suggestions (Gemini); the key stays server-side |

**Authorization rule:** public links (`is_personalized = false`) can be read, created, edited, soft-deleted, and restored without signing in. Personalized links (`is_personalized = true`) require a Clerk session and can only be viewed or modified by their owner.

Request payloads are validated with zod in `api/schema.ts` (UUID format, URL format and `http`/`https` protocol check, slug charset/length/reserved names, no self-referencing redirects).

## Setup

**Prerequisites:** Node 20+ and the Vercel CLI (`npm i -g vercel`).

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create a `.env` file in the project root (it is gitignored):

   | Variable | Used by | Notes |
   |----------|---------|-------|
   | `VITE_CLERK_PUBLISHABLE_KEY` | SPA | Clerk publishable key: the only non-secret variable; Vite only exposes `VITE_*` vars to the browser |
   | `CLERK_SECRET_KEY` | API | Server-only. Verifies Clerk session tokens |
   | `SUPABASE_URL` | API | Server-only. Supabase project URL |
   | `SUPABASE_KEY` | API | Server-only. Supabase API key |
   | `GEMINI_API_KEY` | API | Server-only. Powers AI slug suggestions |

3. Apply the database migrations in the Supabase SQL editor, in order:

   - `migration.sql`: creates the `links` table, its unique slug constraint, and indices
   - `migration_v2.sql`: creates the atomic `increment_clicks` function and a partial index for trash filtering

   RLS is not used; authorization is enforced entirely in the API layer, which is why the Supabase key must stay server-side.

4. For production, set the same variables in your Vercel project's environment settings.

## Commands

| Command | What it does |
|---------|--------------|
| `npm run dev` | Vite dev server for the SPA only (no serverless functions, so `/api` calls will fail) |
| `npm run start` | `vercel dev` for the full local stack (SPA + API functions); run `vercel login` / `vercel link` first |
| `npm test` | Run unit and API auth integration tests using Node's test runner |
| `npm run build` | Type-check and build the production SPA into `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm run typecheck` | Type-check the project with `tsc --noEmit` |

**Deploy:** push to the Git branch connected to your Vercel project; `vercel.json` configures the build, rewrites, and security headers.

## Security model

- **Auth:** the SPA sends Clerk session tokens as bearer tokens when signed in; API handlers verify them with `@clerk/backend` whenever a request targets personalized links or AI slug suggestions.
- **No secrets in the browser:** only the Clerk publishable key is shipped in the SPA bundle. `CLERK_SECRET_KEY`, `SUPABASE_KEY`, and `GEMINI_API_KEY` are read exclusively in serverless functions.
- **Authorization in the API layer:** fail-closed checks ensure only rows with `is_personalized = false` are public, while personalized mutations match both `id` and `user_id` in the database query.
- **URL and slug validation:** stored URLs and redirects are restricted to `http:` and `https:` schemes, and top-level path prefixes (`api`, `assets`) are reserved.
- **Soft deletes:** trashed links stop redirecting immediately but remain recoverable from Trash.
