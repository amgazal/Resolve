# Deploying Resolve

Canonical public URL: **https://resolve.amgazal.com/**. HTTPS is enforced in GitHub Pages.

Resolve has two deployment pieces:

- **Frontend:** Vite/React static build on GitHub Pages.
- **Backend:** Supabase for Postgres, Auth, RLS, and the workflow RPCs.

Without Supabase browser configuration, the frontend uses the in-memory demo adapter. Demo changes reset on reload.

## Independent Relay staging

Use the [Relay staging procedure](RELAY_WITH_SUPABASE.md#phase-13-independent-staging) for a synthetic project, two separate backend processes and a separate static site. Keep the production Pages workflow, domain, GitHub settings and Supabase project unchanged. Obtain approval before provisioning, credential access, publication or hosted tests.

Use a clean staging-only checkout with no existing linked project or local environment files. Verify the CLI project reference and the dry run against the entire supabase/migrations directory before applying changes. Check the final relay_service_roles migration and confirm the Data API excludes private and relay_infra. Enable Auth for the synthetic requester and set the site URL to the staging origin.

For the staging static site, disable auto-deploy. Supply only VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY from the new project, set VITE_BASE_PATH=/ and leave ticket images disabled. Build with `npm ci && npm run build`, serve dist over HTTPS and verify the project origin in network requests before signing in. An absent browser configuration selects the in-memory adapter and invalidates the rehearsal.

## 1. Verify the project locally

Use Node.js 22.20+ on the Node 22 release line and npm. From the project root:

```bash
npm ci
npm run check
npm run dev
```

The repository includes `package-lock.json`; `npm ci` installs its recorded dependency versions.

## 2. Create the Supabase backend

Create a Supabase project. Then apply the database files in this order:

```text
supabase/01_schema.sql
supabase/02_policies.sql
supabase/03_functions.sql
supabase/04_hardening.sql
supabase/05_product_completion.sql
supabase/migrations/20260929000100_conversation_ownership.sql
supabase/migrations/20260929000200_ticket_images.sql
supabase/migrations/20260929000300_workflow_completion.sql
supabase/migrations/20260930000100_requester_refinement.sql
supabase/migrations/20261210000100_relay_notifications.sql
supabase/migrations/20261210000200_restore_staff_queue.sql
supabase/migrations/20261211000100_relay_service_roles.sql
supabase/migrations/20261225000100_follow_up.sql
supabase/migrations/20261226000100_what_fixed_it.sql
```

For a new database, choose either the SQL editor sequence above or the CLI migration below. They contain the same schema, policies, and functions; do not apply both to the same database.

### CLI alternative

With the Supabase CLI installed, run from the project root:

```bash
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push --dry-run
npx supabase db push
```

`supabase/config.toml` is checked in for local development; the CLI is pinned in npm dependencies. Review the dry run before pushing. The migrations include the initial schema, hardening, and product completion. Existing installations should apply only missing migrations, not rerun the bootstrap schema or seed. If the initial schema was installed manually, reconcile its migration history before using CLI migrations.

### Bootstrap the catalog and provision accounts

Auth identities do not automatically join an organization. Apply all migrations, seed a new catalog, create Auth identities, then explicitly provision membership through trusted SQL or server code. Never accept organization or role assignments from signup metadata.

Run the starter seed from your own machine. Supply these variables to the command; the seed script does not load `.env` itself:

```bash
SUPABASE_URL="https://YOUR_PROJECT.supabase.co" \
SUPABASE_SECRET_KEY="YOUR_SECRET_KEY" \
npm run seed
```

`SUPABASE_SECRET_KEY` is privileged. Keep it on your machine or another trusted server-side environment only. Never put it in a `VITE_*` variable, browser code, GitHub Pages settings, or a committed file. If your project still uses legacy keys, `SUPABASE_SERVICE_ROLE_KEY` is supported by the seed script as a fallback and must be protected the same way.

The seed is intentionally a **bootstrap/dev-reset command**, not a production content migration tool. It refuses to run after diagnostic session history exists because diagnosis and troubleshooting-step definitions are not versioned yet.

Create real accounts in **Supabase → Authentication → Users**. They will see an awaiting-access screen until provisioned. In the trusted SQL editor, insert each membership using the verified Auth UUID and intended organization UUID:

```sql
insert into public.users (id, org_id, email, full_name, role)
select id, 'YOUR_ORGANIZATION_UUID'::uuid, email, 'Person Name', 'end_user'
from auth.users
where id = 'VERIFIED_AUTH_USER_UUID'::uuid;
```

Choose `technician` or `admin` deliberately for staff accounts. Confirm the UUIDs and role before executing. Existing memberships are preserved by the migration; review earlier automatically assigned memberships separately. The browser cannot provision itself. An existing account can use **Check access** after provisioning.

## 3. Connect the frontend locally

Copy the example environment file:

```bash
cp .env.example .env
```

Fill in:

```text
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
```

The publishable key is a browser key; the security boundary is the database authorization/RLS configuration. The service-role key is different and must never be exposed to the frontend.

Restart `npm run dev`, sign in with one of the Auth accounts, and verify a complete live flow before deploying.

## 4. Run the database checks

With Docker running and npm dependencies installed:

```bash
npx supabase start -x studio,realtime,imgproxy,logflare,vector,supavisor
npx supabase db lint --level warning
npx supabase test db
npx supabase functions serve ticket-image # run in a separate terminal
npm run test:integration
npx playwright install chromium
npm run test:browser:live
```

The local API uses port 55321 and PostgreSQL uses 55322. `npx supabase db reset --local --no-seed` is available for a disposable development database; it destroys local data and reapplies migrations. Do not use the seed against an organization with diagnostic history.

The pgTAP suite checks schema, grants and integrity. The authenticated suite creates isolated requester, technician and admin accounts across two organizations, then removes only its fixtures. It uses a privileged key solely for fixture setup/cleanup; assertions use real password-authenticated clients. Live browser checks cover refresh restoration and error recovery. These suites refuse non-local endpoints and read local keys from CLI status without storing them in repository files.

The database workflow runs these commands with the npm-pinned Supabase CLI. Before publishing a hosted deployment, repeat representative flows against that configured project; local verification does not establish its deployed migration or Auth settings.

## 5. Configure GitHub Pages

In the GitHub repository:

**Settings → Pages → Build and deployment → Source → GitHub Actions**

Then go to:

**Settings → Secrets and variables → Actions → Variables**

Add these two repository variables:

```text
VITE_SUPABASE_URL
VITE_SUPABASE_PUBLISHABLE_KEY
```

They are injected into the Vite build. If you leave them unset, the deployed project remains a demo using the in-memory adapter.

The Pages workflow uses Vite's default `base: "./"`, and `public/CNAME` names `resolve.amgazal.com`. Do not derive a `/Resolve/` base from the repository name for this custom domain. The same relative build is tested at `/` and `/Resolve/` by `npm run test:paths`; GitHub may redirect the legacy URL to the canonical domain.

The old deployed HTML requested `/Resolve/assets/index-DYAfhbmD.js` (404, HTML MIME). `/assets/index-DYAfhbmD.js` was available (200, JavaScript MIME). Relative `./assets/…` links fix that mismatch without hostname detection.

Every push to `main` runs the TypeScript check, Vitest suite, production build, and Pages deployment. Watch **Actions** for the result.

## 6. Deployment smoke test

After the Pages URL is live, check it once on desktop and once on a phone. In live-backend mode, verify:

```text
sign in
→ start diagnosis
→ refresh midway and resume
→ reach diagnosis
→ record troubleshooting attempts
→ escalate
→ technician opens the same ticket
→ add internal note
→ assign and resolve
→ admin opens a draft without changing the published flow
```

Also run Supabase's Security Advisor after the schema is deployed and inspect any warnings before sharing the live project widely.

## Support image deployment (currently not verified on a hosted project)

The public Pages build currently has no Supabase repository variables and runs demo mode. No hosted project was linked and no management token was available during this pass. Do not infer hosted readiness from local tests.

For an existing hosted project, inspect its migration history and schema first. Apply only missing forward migrations; never reset or seed production. The new changes are `20260929000100_conversation_ownership.sql` and `20260929000200_ticket_images.sql`.

After reviewing the hosted dry run and applying only the required migrations:

```bash
npx supabase functions deploy ticket-image --project-ref YOUR_PROJECT_REF
```

Keep JWT verification enabled. The function additionally authenticates with `auth.getUser()`, reserves an image through a caller-authorized RPC, checks PNG signature/chunks/CRCs/dimensions/size, and uploads with its server-only key. Browsers have no Storage upload/update/delete policy. The private `ticket-attachments` bucket accepts only normalized PNG up to 5 MiB; original JPEG/WebP inputs are re-encoded in the browser. Only committed public-message images can be read, by the owner or same-organization staff. No internal-note attachments exist.

Message text is required. Uploads precede the atomic RPC linking up to three images and performing the workflow transition. Failed uploads/message creation leave **invisible pending reservations**, capped at 12 per uploader, rather than exposing partial messages. Run this on a trusted machine/scheduler daily with server credentials from a secret store:

```bash
npm run cleanup:images
```

The script reads `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (or legacy service-role key). It deletes only unpublished reservations older than 24 hours, locking against finalization, then removes their Storage objects. A Storage removal failure prints the object path and exits nonzero: retain that log and retry removal with trusted tooling. Do not lose failed-cleanup logs. There is no browser delete or message-edit feature. Resolved tickets reject both reservations and messages.

Test disposable requester, technician, admin, second-requester, other-organization and anonymous clients on the hosted project before enabling `VITE_TICKET_IMAGES_ENABLED=true` in the GitHub repository variables. Verify valid PNG/JPEG/WebP input, invalid bytes/MIME/size/count, read boundaries, pending-upload invisibility, atomic send/wait, terminal resolution, function logs, and scheduled cleanup. The checked-in integration suites deliberately refuse hosted URLs; reproduce representative checks with explicitly disposable hosted fixtures. Then rebuild/deploy and verify uploads directly at the canonical domain. Until these steps pass, leave the flag unset/false.

For the current public demo deployment, `npm run test:production` runs the demo browser journeys directly on `https://resolve.amgazal.com/`. It intentionally fails if demo role controls are absent; do not treat it as a hosted-account test.

## Requester refinement migration

Apply missing `20260930000100_requester_refinement.sql` after reviewing migration history. It adds owner/org/in-progress-only metadata corrections, makes confirmed last-answer rewind clear obsolete attempts atomically, and adds public-only last activity to the requester projection. It does not change RLS grants on tables, category/tree/version traversal, Storage access, or existing diagnostic content. No seed was run for the wording changes; the built-in presentation guidance is bundled with the app.

Initial screenshots are normalized locally and uploaded only after the normal escalation RPC returns a ticket. The existing ticket-image function and message RPC remain the only upload/linking path. A later image failure leaves the ticket intact; the tab retains files for retry through My requests. Reload discards staged files, but live tickets and successfully linked images persist. Keep the hosted upload gate disabled until the existing hosted verification and cleanup prerequisites above are satisfied.

## Ticket notifications

Apply the outbox, staff-queue and restricted service-role migrations through 20261211000100. Provision separate publisher and receiver logins and run the server-side publisher and receiver alongside the existing deployment. See [Relay setup and recovery](RELAY_WITH_SUPABASE.md).
