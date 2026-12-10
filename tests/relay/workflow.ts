import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, fork } from "node:child_process";
import { createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RelayClient, uuid, type EventClaim } from "../../scripts/relay/client";
import { required } from "../../scripts/relay/database";
export async function verifyRelay(ticket: string, service: SupabaseClient, requester: SupabaseClient) {
    async function startReceiver() {
        const child = fork("scripts/relay/receiver.ts", [], { execArgv: ["--import", "tsx"] });
        await Promise.race([once(child, "message"), once(child, "exit").then(() => { throw new Error("receiver exited before listening"); })]);
        return child;
    }
    let receiver = await startReceiver();
    async function stopReceiver() {
        const stopped = once(receiver, "exit");
        receiver.kill();
        await stopped;
    }
    try {
        assert(uuid.test(ticket));
        const sql = (statement: string) => execFileSync("docker", ["exec", "-i", "supabase_db_resolve-relay-pilot", "psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], { input: statement, encoding: "utf8" }).trim();
        const row = "private.relay_outbox where ticket_id='" + ticket + "'";
        assert.equal(sql("select state from " + row), "pending");
        const event = sql("select id from " + row);
        assert(uuid.test(event));
        assert((await requester.rpc("claim_relay_event")).error);
        assert((await requester.rpc("receive_ticket_notification", { p_event: event, p_ticket: ticket })).error);
        const org = sql("select org_id from public.tickets where id='" + ticket + "'");
        assert(uuid.test(org));
        const before = sql("select count(*) from private.relay_outbox");
        sql("begin; insert into public.tickets(org_id,reference,subject) values('" + org + "','rollback-probe','test'); rollback;");
        assert.equal(sql("select count(*) from private.relay_outbox"), before);
        const publisher = (overrides: NodeJS.ProcessEnv = {}) => execFileSync(process.execPath, ["--import", "tsx", "scripts/relay/publisher.ts", "--once"], { env: { ...process.env, ...overrides }, stdio: "inherit" });
        publisher({ RELAY_URL: "http://127.0.0.1:1" });
        assert.equal(sql("select state||':'||last_error from " + row), "pending:transient");
        const due = () => sql("update private.relay_outbox set next_attempt_at=now(),expires_at=case when state='publishing' then now() end where id='" + event + "'");
        due();
        publisher({ RELAY_API_KEY: "revoked-fixture-credential" });
        assert.equal(sql("select state||':'||last_error from " + row), "failed:permanent");
        sql("update private.relay_outbox set state='pending', attempts=11,next_attempt_at=now() where id='" + event + "'");
        publisher({ RELAY_URL: "http://127.0.0.1:1" });
        assert.equal(sql("select state||':'||attempts from " + row), "failed:12");
        sql("update private.relay_outbox set state='pending', attempts=0,next_attempt_at=now() where id='" + event + "'");
        const claim = async (): Promise<EventClaim> => {
            const r = await service.rpc("claim_relay_event");
            assert.ifError(r.error);
            assert.equal(r.data.length, 1);
            return r.data[0];
        };
        const results = await Promise.all([service.rpc("claim_relay_event"), service.rpc("claim_relay_event")]);
        for (const r of results)
            assert.ifError(r.error);
        assert.equal(results.flatMap(r => r.data).length, 1);
        due(); // first claimant exited before submission
        const lost = await claim();
        const job = await new RelayClient(required("RELAY_URL"), required("RELAY_API_KEY")).submit(lost);
        due(); // Relay accepted; no acknowledgement reached Resolve
        publisher();
        assert.equal(sql("select job_id from " + row), job);
        const stale = await service.rpc("finish_relay_event", { p_event: event, p_claim: lost.claim, p_job: job, p_failure: null });
        assert.ifError(stale.error);
        assert.equal(stale.data, false);
        const endpoint = required("RELAY_URL") + "/v1/jobs/" + job;
        const status = (key: string) => fetch(endpoint, { headers: { Authorization: "Bearer " + key } });
        assert.equal((await status(required("PILOT_OTHER_KEY"))).status, 404);
        let detail;
        for (let i = 0; i < 400; i++) {
            const response = await status(required("RELAY_API_KEY"));
            assert.equal(response.status, 200);
            detail = await response.json();
            if (detail.status === "succeeded")
                break;
            if (detail.status === "dead")
                throw new Error("Webhook job exhausted attempts");
            await delay(250);
        }
        assert.equal(detail.status, "succeeded");
        assert.equal(detail.queue, "notifications");
        assert(detail.attempt_count >= 2);
        await stopReceiver();
        receiver = await startReceiver();
        const body = JSON.stringify({ event_id: event, event_type: "ticket.created.v1", data: { ticket_id: ticket } });
        const deliver = (stamp: string, key: string) => fetch("http://127.0.0.1:55880/events/tickets", { method: "POST", body, headers: {
                "x-relay-timestamp": stamp, "x-relay-event-id": event, "x-relay-signature": "sha256=" + createHmac("sha256", key).update(stamp + "." + event + ".").update(body).digest("hex")
            } });
        const now = String(Math.floor(Date.now() / 1000));
        assert.equal((await deliver(now, "invalid")).status, 401);
        assert.equal((await deliver("1", required("RELAY_SIGNING_SECRET"))).status, 401);
        assert.equal((await deliver(now, required("RELAY_SIGNING_SECRET"))).status, 204);
        const result = await requester.rpc("get_my_ticket", { p_ticket_id: ticket });
        assert.ifError(result.error);
        assert.equal(result.data.messages.filter((m: {
            senderKind: string;
        }) => m.senderKind === "system").length, 1);
        assert.equal(sql("select count(*) from private.relay_receipts where event_id='" + event + "'"), "1");
        console.log(JSON.stringify({ ticket, event, job, attempts: detail.attempt_count, notifications: 1 }));
    }
    finally {
        await stopReceiver();
    }
}
