# Resolve

Resolve turns vague IT problems into guided troubleshooting and structured support tickets. It includes a requester flow, a technician desk, and an admin editor for diagnostic questions.

**[Try the demo](https://resolve.amgazal.com/)**, which uses example data, or **[run it on your own server](docs/SELF_HOSTING.md)**:

```bash
git clone https://github.com/amgazal/Resolve.git && ./Resolve/self-host/start.sh
```

That starts the complete help desk with accounts, a real database and background jobs, using only Docker. There are no outside services to sign up for.

## What it does

A requester describes the problem, selects a category, and answers one question at a time before trying suggested fixes. The selected category and answers determine the diagnostic path; the written description stays with the report as context. If the issue needs a technician, the requester reviews a handoff containing their answers, device details, and attempted fixes before sending it.

## Key features

- Guided troubleshooting for network, login, software, hardware, printing, and general issues.
- **Device check.** On the fix screen, Resolve can test the connection, clock and browser of the device in use, and says what the result means for the current problem. A clock that is five minutes off, for example, explains failing sign-in codes. The requester chooses whether to include it in the request.
- **Steps on your phone.** Some fixes disconnect or restart the device someone is reading them on. A QR code opens the same steps on a phone without signing in. The link holds only the diagnosis and operating system, never the report.
- **Step timers.** A step that says to wait ("off for five seconds") offers a timer for that wait.
- **Shared-problem alerts.** When three or more people get the same assessment within three hours, the IT desk groups them, so a technician can look at them together and send everyone one update.
- A diagnostic trail shared between the requester flow and ticket detail view.
- My requests with an asynchronous public conversation, separate from internal IT notes. Sending a reply and waiting is atomic; a requester reply returns waiting work to needs review.
- A technician queue with personal/unassigned/waiting/needs-review filters and a Path Library of reusable question/answer paths and troubleshooting attempts.
- An admin editor with local draft preview, backend validation, read-only version history, and an organization-scoped audit trail.
- **Self-hosted.** First-run setup, invitations by link, roles, password resets and access removal, with sessions and passwords handled by Resolve's own server.
- **Background work on [Relay](https://github.com/amgazal/relay-queue), my own job queue.** Every ticket is confirmed to the requester, and one that nobody picks up is raised after four hours. Tickets still go through while Relay is down.
- A demo mode that runs in the browser with no database.

## Engineering

- **Postgres controls the diagnostic flow.** The browser submits an option ID. Database functions verify that it belongs to the current question, record the answer, and return the session state. Troubleshooting results must be recorded in order and cannot be overwritten.
- **Authorization lives in the database.** The server or Supabase Auth identifies the user; PostgreSQL row-level security and function checks enforce roles and organization boundaries. Ticket updates and internal notes use explicit RPCs. The Data API views use `security_invoker` to respect the underlying policies. Private policy helpers are outside the exposed schema; explicit grants restrict direct authoring to draft fields. Server-side text limits reject oversized input without truncating it.
- **Question trees are versioned.** Editing creates or reopens a draft. Publishing rejects missing roots, unanswered questions, unreachable nodes, and cycles, then archives the previous version. Existing sessions keep their original tree.
- **Three backends share a TypeScript contract.** Resolve's own server, Supabase and the in-memory demo implement the same [`Api` interface](./src/types.ts). Vitest exercises the mock adapter's workflow rules independently of the React interface.
- **Live sessions resume from the backend.** The app saves the unfinished diagnostic session's ID locally and fetches its state from Postgres after refresh.
- **No ticket is lost to the queue.** Creating a ticket also writes an outbox row in the same transaction. A publisher turns rows into Relay jobs using the event ID as the idempotency key, so a crash can repeat a submission but not lose or double it.
- **The interface accounts for keyboard and mobile use.** Text contrast is checked at WCAG AAA (7:1) in the browser tests. The ticket dialog implements focus trapping, focus restoration, and Escape-to-close. Small screens use queue cards, and animations respect reduced-motion preferences.

## Tech stack

| Area | Technologies |
| --- | --- |
| Frontend | React, TypeScript, Vite, CSS |
| Backend | Node.js, PostgreSQL 17, SQL functions, row-level security, Relay. Supabase as an alternative |
| Testing | Vitest, pgTAP, authenticated Supabase requests, Playwright and axe |
| Delivery | Docker Compose, GitHub Actions, GitHub Pages |

## Running locally

Use Node.js 22.20+ on the Node 22 release line and npm. CI uses Node 22.

```bash
npm ci
npm run dev
```

Open the local URL printed by Vite. With the Supabase browser variables unset, choose **Requester**, **IT Technician**, or **Administrator** from the demo exploration screen. Use **Switch role** in the header to explore another surface; no credentials are required in demo mode.

Demo data, edits, and sessions reset on reload. Queue metrics and example accounts in this mode are fixtures.

To use Supabase instead of the self-hosted server, follow the [deployment guide](./DEPLOYMENT.md) to apply the database schema, seed the catalog, and create accounts. Then copy [`.env.example`](./.env.example) to `.env`, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`, and restart Vite. Keep privileged seed keys out of all `VITE_*` variables.

## Checks and deployment

```bash
npm run check
npm audit
npx playwright install chromium
npm run test:browser
npm run test:paths
```

`npm run check` runs TypeScript checking, Vitest, and a production build. The small Playwright suite checks demo journeys, modal keyboard behavior, unsaved edits, axe findings, and overflow at 320–1440px using a `/Resolve/` base path. The [database tests](./supabase/tests/database/schema_security_test.sql) cover policy structure, view configuration, cross-tree and cross-organization constraints, and resolution timestamps. See [DEPLOYMENT.md](./DEPLOYMENT.md) for local database checks and GitHub Pages setup, and [FINAL_REVIEW.md](./FINAL_REVIEW.md) for manual verification steps.

`npm run test:server` checks the self-hosted server against real PostgreSQL and Relay. `npm run test:self-host` drives a fresh installation in a browser, from the setup code to a confirmed ticket, and CI runs it against the Docker images.

With Docker running, the pinned Supabase CLI provides local backend checks:

```bash
npx supabase start -x studio,realtime,imgproxy,logflare,vector,supavisor
npx supabase db lint --level warning
npx supabase test db
npx supabase functions serve ticket-image # run in a separate terminal
npm run test:integration
npm run test:browser:live
```

The integration suite creates temporary accounts in two organizations, signs in through Auth, tests allowed and denied requests, and removes its fixtures. The live browser suite includes session restoration, failure recovery, public replies, provisioning, and preview isolation. See FINAL_REVIEW.md for which checks have actually run on this revision. Both refuse remote endpoints. Local ports are 55321 (API) and 55322 (database), avoiding the usual Supabase defaults.

Pull requests run application, browser, database, and authenticated integration checks in GitHub Actions. Supabase CLI is pinned to 2.117.0 in `package.json`. The Pages workflow builds and deploys on pushes to `main`; without Supabase browser variables, the deployed build uses demo mode.

## Current limitations

- The device check runs in a browser. It tests whether the device reaches Resolve's own site, not the whole network, and it describes the device in use, which may not be the one with the problem.
- Shared-problem alerts match on the assessment, so they are a prompt to look, not proof of one cause. They are worked out from the tickets already on screen.
- The phone page covers the built-in diagnoses. A diagnosis an organization writes itself does not get a code.
- Path Library entries are references for staff; they never change published questions. Legacy saved entries may lack the richer snapshot.
- Question trees are versioned, but diagnosis wording and troubleshooting steps are shared definitions. The seed script refuses to reseed an organization with diagnostic history.
- On Supabase, new accounts wait until a trusted process assigns an organization and role. The invitation screens are part of the self-hosted server.
- Conversations and the queue refresh after local actions or an explicit refresh; there is no realtime subscription or notification delivery. Resolved tickets are terminal; reopening is not supported.
- Browser coverage is a small Chromium smoke suite, not exhaustive cross-browser or accessibility certification.

## Conversation and support images

**Send message** appends a public reply, moves the ticket to Assigned, and claims an unassigned ticket for the acting technician. **Send & wait for reply** appends the reply and changes the status to Waiting in the same transaction; an unassigned ticket is assigned to the acting technician. The composer explains that assignment. While Waiting, only ordinary Send is shown; Resume work is a separate action. A requester reply returns Waiting to Needs review and preserves assignment.

Requesters can stage optional screenshots on the first screen, keep them through diagnosis, and add/remove them on the final review. Images stay local until escalation creates a ticket, then use the existing secure public-message pipeline. If upload fails, the ticket remains sent and My requests offers a retry while the tab remains open. Images can also attach to an existing request in My requests or the technician's public conversation. Text is required for context; image-only messages are deliberately not supported. Accept JPEG, PNG, and WebP, at most **3 per message / 5 MiB each**. Images are decoded with orientation, resized to a maximum 4096-pixel edge, and re-encoded as PNG to preserve screenshot detail and remove EXIF/GPS metadata. The normalized result must also fit 5 MiB; large photographs may need a smaller source. No location information is extracted or stored.

A byte-validating authenticated Edge Function writes only bounded PNGs without metadata chunks into private Supabase Storage. Metadata and message linking are explicit tables/RPCs; unpublished uploads cannot be viewed. Downloads require current requester/staff authorization. Object URLs are local, revoked on unmount, and not public Storage links. Abandoned reservations require the documented daily cleanup command.

Demo attachments live only in memory and reset on reload. Hosted images are **disabled by default** (`VITE_TICKET_IMAGES_ENABLED=false`); enable only after all required migrations, the function, private bucket/policies, cleanup, and hosted tests are verified. See [deployment steps](./DEPLOYMENT.md) and [recorded verification](./FINAL_REVIEW.md).

## Requester review and guidance

My requests groups **Needs your reply**, **With IT**, and **Resolved**. `needs_review` reads “IT is reviewing your reply”; only `waiting` needs requester action. Groups sort by public message activity, creation, or resolution, never internal-note activity.

Before sending, requesters can edit description/device/system through an owner-only RPC, update the IT note, and remove/add staged images. “Change my last answer” rewinds authoritative state and clears obsolete attempts after confirmation; earlier answers can then be undone one at a time. Changing category explicitly abandons the current session and resets answers, notes, and staged images.

Built-in troubleshooting guidance uses stable diagnosis keys and ordered step positions in `src/data/guidance.ts`, with the selected OS for MFA clock settings. Keep those built-in positions stable when maintaining the catalog. Unknown authored diagnoses retain stored instructions. This presentation layer does not rewrite historical wording or attempt titles; no production seed is needed or appropriate.

The [Relay integration guide](RELAY.md) covers the separate publisher and webhook receiver used with Supabase. The self-hosted server has both built in.
