# OHMployee Web

Next.js App Router foundation for the OHMployee workforce operations platform.

## Development

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Foundation Layout

- Routes and layouts live in `src/app/**`.
- Reusable UI and feature presentation components live in `src/components/**`.
- Shared clients, providers, and integration contracts live in `src/lib/**`.

## Environment

Copy `.env.example` to `.env.local` and provide Supabase project values before testing auth-backed flows. `NEXT_PUBLIC_SITE_URL` is required in production.

```bash
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

Operations scripts do not auto-load `.env`; export their project references and tokens in the shell, for example:

```bash
STAGING_PROJECT_REF=
PROD_PROJECT_REF=
SUPABASE_ACCESS_TOKEN=
QA_SUPER_ADMIN_AUTH_UID=
```

Optional overrides: `STAGING_URL`, `OHM_WEB_REPO`, `OHM_MOBILE_REPO`, and `OHM_MOBILE_MIGRATIONS_DIR`.

## Architecture Notes

Keep the web client thin. Business rules, RBAC, RLS, and data integrity belong in Supabase.
