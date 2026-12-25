# Relay with Supabase

> Running Resolve yourself? You don't need this page. The [self-hosted server](docs/SELF_HOSTING.md) submits and collects its own jobs. This describes the earlier setup, where Resolve's data lives in Supabase and Relay delivers signed webhooks.

When a requester escalates a diagnostic session, the existing authorized Supabase RPC creates the ticket and its audit history. The requester already has a conversation for following progress. A durable system message in that thread acknowledges arrival at the IT desk, without emailing personal data or requiring a new inbox. This integration runs in live Supabase mode. The static Vite demo keeps its in-memory adapter.

```mermaid
sequenceDiagram
    participant UI as Resolve requester
    participant DB as Resolve PostgreSQL
    participant P as Resolve publisher
    participant Q as Relay API and worker
    participant R as Resolve receiver
    UI->>DB: escalate_session (existing authorization)
    DB->>DB: Commit ticket, audit and outbox event together
    P->>DB: Claim event with expiring token
    P->>Q: Submit webhook.deliver with event UUID as idempotency key
    P->>DB: Record Relay job UUID with claim token
    Q->>R: Signed ticket.created.v1 body
    R->>DB: Commit receipt and system message together
    UI->>DB: Read existing ticket conversation with requester RLS
```

## Services and configuration

Apply migrations 20261210000100 and 20261210000200 through the normal Supabase migration process. The first adds a ticket insert trigger and service-only RPCs. Existing tickets receive no retroactive events. The second restores the technician-only predicate on the queue view that the workflow-completion migration omitted. The original ticket access policies and escalation RPC continue to govern browser writes.

Deploy the frontend as before. Run two independent Node processes with the repository's existing tsx runtime. The publisher polls durable database state and supports multiple replicas. The receiver listens on loopback by default. Terminate HTTPS at an ingress for the receiver and expose only POST /events/tickets. Keep both processes, Supabase service credentials, and administrative access outside the browser deployment. Each process uses a separate PostgreSQL login belonging to exactly one infrastructure group. Apply migration 20261211000100 before deploying these binaries. Coordinate the switch with stopping the Phase 10 publisher and receiver because the old public RPC names move into relay_infra. Production packaging must include tsx or compile these scripts during build.

| Process | Command | Required server environment |
|---|---|---|
| Publisher | `node --import tsx scripts/relay/publisher.ts` | RESOLVE_PUBLISHER_DATABASE_URL, RELAY_URL, RELAY_API_KEY |
| Receiver | `node --import tsx scripts/relay/receiver.ts` | RESOLVE_RECEIVER_DATABASE_URL, RELAY_SIGNING_SECRET. Optional RECEIVER_HOST and RECEIVER_PORT. |

Provision an application with `docker compose exec -T api /relay-admin create Resolve` in Relay. Run `/relay-admin issue APP_UUID` in the API container, store the bearer secret in the publisher's secret store, and retain the displayed key UUID for revocation. To rotate, issue a second key, replace the publisher credential, verify publication, then revoke the old key. Configure worker RELAY_QUEUES to include notifications and RELAY_WEBHOOK_DESTINATIONS with an entry named APP_UUID/ticket-events. Set its URL to the receiver HTTPS endpoint and its secret to the same independently generated 32-byte-or-longer secret held by the receiver. Coordinate signing-key changes by pausing these workers, updating both sides, then resuming. Keep queued jobs during rotation.

## Guarantees and recovery

A trigger inserts one outbox row per committed ticket. The versioned notification contains only the event and ticket UUIDs. No network request occurs in the business transaction. A publisher claims one row with FOR UPDATE SKIP LOCKED, increments its attempt count and commits a 30-second lease. The API call has a five-second deadline. Finishing requires the same unexpired claim token. A lost response, or a crash after Relay acceptance, replays the same immutable version-1 request and application-scoped key. Retain the original submission envelope when adding later event versions. The guarantee depends on retaining the Relay job and its idempotency key.

Transient transport, 408, 429 and 5xx failures retry with exponential backoff capped at 15 minutes. Other HTTP failures become failed events. Twelve claims exhaust the automatic budget. The next publisher reclaims expired work or marks an exhausted lease failed. Published means Relay durably accepted the job. Worker execution and webhook delivery are at least once.

The receiver verifies HMAC-SHA256 over timestamp, event ID and unmodified body bytes using constant-time comparison, checks the five-minute timestamp window, and validates the event type, header ID and ticket ID. The signing secret is unique to this destination. The database verifies the event-ticket pairing. A unique receipt and the requester-visible message commit in the same transaction. A lost 204 causes another delivery and one durable message. This applies for the lifetime of the ticket and its receipt. Deleting the ticket cascades to its integration records.

## Local verification

Use Docker Desktop, Node with npm, Python 3 and OpenSSL. From the Resolve checkout, with Relay available locally:

```sh
npm ci
backend="$(mktemp -d)/backend"
sh tests/relay/start-local.sh "$backend"
python3 tests/relay/pilot.py /absolute/path/to/relay-queue "$backend"
node_modules/.bin/supabase db lint --local --level warning --workdir "$backend"
node_modules/.bin/supabase test db --workdir "$backend"
node_modules/.bin/supabase stop --workdir "$backend"
```

The script launches a fresh Relay Compose project, provisions two applications, wires the dedicated worker, and invokes the same password-authenticated Supabase workflow used by the live UI. It runs a real publisher and receiver, forces claim expiry, drops a successful receiver response, restarts the receiver and checks the requester-visible conversation. It prints the ticket, outbox event, Relay job and count. A second test signs in with Playwright, submits a ticket through Send to IT, then checks the rendered acknowledgement in My requests. Install Chromium with npx playwright install chromium before first use. The role fixture removes its synthetic records afterward. The pilot refuses a backend outside its named local project and loopback API port. Keep port 55880 available. Docker Desktop must be able to reach the host loopback receiver through host.docker.internal.

The test TLS proxy has an isolated, internal-only Docker subnet (11.250.199.0/29). Docker DNS resolves ticket-receiver.test to its fixture interface. The worker trusts the temporary test certificate. The fixture forwards only to the local receiver and intentionally drops the first committed reply. Use this network only on a host where its subnet is unused. Production uses real public IPv4 HTTPS and the unchanged scoped webhook transport. The proxy, test CA and fault injection belong only to the test project.

## Operator diagnostics

1. Query Resolve as an operator. Start with `select id,ticket_id,state,attempts,next_attempt_at,expires_at,last_error,job_id from private.relay_outbox order by created_at desc limit 50`. Pending rows accrue normally during Relay outages. Check the running publisher, next attempt, connection settings and database health. An expired publishing row is reclaimable.
2. A permanent publication failure can indicate a revoked credential, an incompatible request, or an idempotency conflict. Inspect publisher category logs and credential status. Resolve the cause first. Requeue a specific failed event with `update private.relay_outbox set state='pending', attempts=0, next_attempt_at=now(), last_error=null where id='EVENT_UUID' and state='failed'`. Keep the event ID and payload unchanged. Investigate a fingerprint conflict before replaying.
3. For a published event, fetch GET /v1/jobs/JOB_UUID with the Resolve bearer credential. Check the queue, status, attempt count and safe last error. A queued job requires a worker consuming notifications. A dead delivery requires diagnosis before POST /v1/jobs/JOB_UUID/retry. Check the configured alias, URL, TLS trust, public DNS, receiver health and signing key.
4. A 401 from the receiver indicates signature or timestamp rejection. Compare clocks and the configured secret without logging either the signature or request body. A 422 indicates no matching committed ticket/event. A 503 can indicate a Resolve database failure. Check `private.relay_receipts` by event ID and `ticket_messages` by ticket ID. Repeated successful deliveries reuse the receipt. Do not clear it to force redelivery.

## Service identities, rotation and recovery

The PostgreSQL groups resolve_relay_publisher and resolve_relay_receiver have NOLOGIN and no table privileges. Only the publisher group can claim, finish and read aggregate outbox status. Only the receiver group can apply the receipt operation. The functions run with fixed empty search paths, bind their arguments and reference qualified application objects. The browser-facing PostgREST schema excludes relay_infra. Membership in both groups, database ownership or a service-role API key is unnecessary. Keep recovery SQL with the existing database operator.

Using an operator connection, create a new LOGIN role for each service. For example:

```sql
create role resolve_publisher_v1 login nosuperuser nocreatedb nocreaterole nobypassrls in role resolve_relay_publisher;
create role resolve_receiver_v1 login nosuperuser nocreatedb nocreaterole nobypassrls in role resolve_relay_receiver;
```

Use psql's interactive password command (for example, `\password resolve_publisher_v1`) or a secret-management procedure that keeps credentials out of SQL transcripts. Supply a percent-encoded PostgreSQL connection URL without query parameters, and only the corresponding URL to each service. Direct non-loopback connections require certificate verification. Configure the provider CA in the Node process trust store. The client disables prepared statements and uses at most two connections per process. Direct local PostgreSQL logins were exercised. Hosted Supabase pooler routing for custom roles, TLS trust and administrative role-creation privileges require verification for your project.

Rotate by creating a second login in the same group, switching the process, verifying readiness, then disabling the retired login with ALTER ROLE ... NOLOGIN. Existing sessions survive password changes and NOLOGIN. Terminate sessions for that exact retired username via pg_terminate_backend and remove the login once drained. Recheck grants after platform or schema changes. Browser and service-role credentials grant no direct EXECUTE on these infrastructure functions.

## Retention contract

There is no time-based purge. As long as a ticket exists, retain its outbox event and receipt, including failed and published events. As long as the originating application can retry, retain the Relay job, its application-scoped idempotency key and attempt history. A publisher may claim at most 12 times per recovery cycle, with leases of 30 seconds and backoff capped at 15 minutes, but outage, operator reset, dead-letter recovery, long scheduling delays and manual Relay retries make elapsed time alone insufficient. The five-minute signature window limits an individual signed attempt. A later valid attempt receives a fresh signature.

Explicit business deletion cascades to the Resolve event and receipt. The receiver then rejects that event-ticket pair and cannot recreate its notification. Never repurpose ticket or event UUIDs. Replay after deleting a Relay ledger, restoring mismatched backups or reusing a UUID is outside the recovery contract. Pause producers and workers before a restore, reconcile event UUIDs, Relay job IDs, receipts and ticket messages against a common recovery point, then resume. Never reset all failed or published rows as a recovery shortcut.

Run tests/relay/retention.sql with an operator connection to inspect counts and a bounded 100-row sample. Relay has the corresponding ops/retention.sql. Both use read-only transactions. The eligible set is empty, including during concurrent execution. Storage growth is the cost of retaining replay identity indefinitely. Compact tombstones would need atomic migration of the key, original request fingerprint and business effect identity before enabling deletion.

## Operational signals

The publisher's loopback metrics listener defaults to port 55881 and the receiver's to 55882. Override RESOLVE_METRICS_PORT per process. GET /healthz checks process responsiveness. GET /readyz checks database connectivity and service function privilege; it does not probe Relay or the downstream business effect. GET /metrics emits Prometheus samples. Protect access through the host or a restricted monitoring proxy. One-shot publishers do not start a listener.

Publisher gauges include pending, oldest_seconds (all unpublished states), published, failed, expired and retry_attempts from durable rows. submission_failures_total and submission_seconds_sum/count measure this process's submissions. Receiver counters include processed_total, duplicates_total, signature_rejections_total (includes expired), expired_signatures_total, failures_total and execution_seconds_sum/count. Process counters reset on restart; a metric first appears when observed. Use one publisher snapshot per database for aggregate alerts. Logs correlate ticket and event IDs; publication logs also carry Relay job ID. Look up the job's attempts using the dedicated application credential. No ticket contents are needed for this investigation.

Resolve consumes the unpublished @amgazal/relay-sdk tarball from vendor through its npm lockfile. A clean npm ci uses that artifact. For updates, run npm test and npm pack in Relay's packages/relay-sdk, copy the new versioned tarball into vendor, update the local file dependency with npm install, and rerun the integration pilot. The SDK handles HTTP and errors. Resolve owns retries, immutable event envelopes and all database operations.

## Phase 12 hosting checks

Each connection URL must contain a single host, explicit username, password and database. Percent-encode individual credential fields and omit query strings and fragments. Use a provider DNS name with the correct CA trust chain. Set NODE_EXTRA_CA_CERTS to a read-only CA bundle before starting Node when needed. Plaintext is reserved for localhost, 127.0.0.1 and ::1. A malformed database URL now yields a generic configuration error. Do not disable Node certificate validation. The publisher must use HTTPS for remote Relay origins.

Prefer direct long-lived connections where routing permits. For IPv4-only hosts evaluate the shared session pooler using the project-specific connection details and each restricted login. Before enabling transaction pooling, test both logins, role membership, effective statement timeout, TLS hostname validation and revocation through the actual pool. The driver disables prepared statements. That setting alone cannot establish compatibility with a hosted pooler. Verify the selected login with SELECT current_user and test that it cannot execute the other service's functions. Never substitute a project owner credential. See [Supabase connections](https://supabase.com/docs/guides/database/connecting-to-postgres) and [TLS verification](https://supabase.com/docs/guides/platform/ssl-enforcement).

Readiness now requires a writable session, schema usage and execution privileges for all functions used by that process. Use an external probe timeout. Monitor job progress separately. Budget two connections per process including overlapping replicas during rotation. SIGTERM closes the receiver listeners and allows active requests to finish before closing the database pool. Give the supervisor time for the request deadline and database shutdown. After a hard kill, retain the receipt and let Relay redeliver.

Run `node --import tsx --test tests/relay/database.test.ts` for offline configuration checks. The Phase 12 local pilot used password-authenticated direct PostgreSQL and a fixture HTTPS webhook. Hosted logins, certificate trust and Supavisor remain unverified. The readiness endpoint is only active for a running service, so include a continuous publisher in staging alongside the one-shot pilot.

## Phase 13 independent staging

Only use new staging resources after approval. Keep all production data, credentials and endpoints out of the rehearsal. Apply this repository's migrations to the separate synthetic Resolve project and provision the restricted logins above. Review grants with each real login, test denials, then deploy the receiver before enabling Relay delivery and starting the publisher. Keep all signing and publishing credentials out of the frontend.

Build and check the images locally from this checkout with Docker running.

```sh
for service in publisher receiver; do
  docker build -f Dockerfile.relay --target "$service" -t "resolve-${service}:check" . || exit 1
done
python3 tests/relay/images.py
```

The image test uses isolated PostgreSQL with fixture parent tables. The complete local integration uses the local Supabase setup above. Add `--restore` to the pilot command to restore archived Relay databases and selected Resolve tables in disposable databases. The drill covers mismatched recovery points and deliberate loss of a receipt. It excludes full Auth, Storage and policy restoration. Keep these destructive fixture tests local.

Use separate apps with ops/relay/receiver.toml and ops/relay/publisher.toml, one 512 MB machine each, with the reviewed linux/amd64 image digest for that role. Supply the exact expected DNS name as RESOLVE_DATABASE_HOST and the provider CA as DB_CA_BASE64 for /db-ca.pem. Verify CA and hostname rejection before serving traffic. Each process receives only its own URL and service secrets.

| App | Private values | Ingress |
|---|---|---|
| Receiver | RESOLVE_RECEIVER_DATABASE_URL and RELAY_SIGNING_SECRET matching the scoped worker alias | Public HTTPS /events/tickets to 55880 only |
| Continuous publisher | RESOLVE_PUBLISHER_DATABASE_URL, HTTPS RELAY_URL and dedicated RELAY_API_KEY | None |

The images set --hosted. The metrics listeners then bind on :: inside the machine. Restrict 55881 and 55882 to private monitoring and readiness probes. Never publish the ports. Confirm the receiver can start before workers send traffic and that a publisher restart reclaims expired outbox leases.

### Authorized browser acceptance

Deploy the frontend with only the new Resolve project's public client settings, disable automatic deployment and verify its project ID. Seed a synthetic end_user and the Connection fixture from tests/live/recovery.spec.ts with Laptop, macOS and a Yes answer leading to diagnosis. Install the locked dependencies and Playwright Chromium on the test host. Set STAGING_UI_ORIGIN to the exact HTTPS origin containing staging, APPROVED_STAGING_ORIGIN to the independently approved same origin and STAGING_SUPABASE_ORIGIN to the new HTTPS project origin. Inject STAGING_EMAIL and STAGING_PASSWORD privately. Run `node --import tsx tests/relay/staging.ts`. The check limits browser requests to those origins and submits a real synthetic ticket. An interrupted run may have committed a ticket. Reconcile before repeating.

Correlate the displayed reference with ticket ID, event UUID, published job ID, attempts, receipt and exactly one acknowledgement in My requests. Repeat on fresh synthetic tickets through an approved staging proxy that discards one successful receiver response after commit. Restart only the staging receiver before retry. Restore the normal endpoint, check the same event has multiple attempts and one receipt and message after drain, then reload My requests. The browser assertion alone only checks the first visible result. Retire synthetic sessions, accounts and credentials after evidence collection. Neither hosted scenario has run.
