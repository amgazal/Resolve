# Ticket creation notifications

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

Deploy the frontend as before. Run two independent Node processes with the repository's existing tsx runtime. The publisher polls durable database state and supports multiple replicas. The receiver listens on loopback by default. Terminate HTTPS at an ingress for the receiver and expose only POST /events/tickets. Keep both processes, Supabase service credentials, and administrative access outside the browser deployment. The pilot uses the existing service role, which has broad database privileges. Replace it with restricted service identities before a wider rollout. Production packaging must include tsx or compile these scripts during build.

| Process | Command | Required server environment |
|---|---|---|
| Publisher | `node --import tsx scripts/relay/publisher.ts` | SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RELAY_URL, RELAY_API_KEY |
| Receiver | `node --import tsx scripts/relay/receiver.ts` | SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RELAY_SIGNING_SECRET. Optional RECEIVER_HOST and RECEIVER_PORT. |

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
