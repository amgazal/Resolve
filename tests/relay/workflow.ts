import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, fork } from "node:child_process";
import { createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import {RelayClient} from "@amgazal/relay-sdk";
import { submitEvent,uuid, type EventClaim } from "../../scripts/relay/client";
import { required, database } from "../../scripts/relay/database";
export async function verifyRelay(ticket: string, requester: SupabaseClient) {
    const {RESOLVE_PUBLISHER_DATABASE_URL,RESOLVE_RECEIVER_DATABASE_URL,RELAY_SIGNING_SECRET,RELAY_API_KEY,
        SUPABASE_SERVICE_ROLE_KEY: _service, SUPABASE_SECRET_KEY: _secret,PILOT_OTHER_KEY: _other,...base}=process.env;
    const receiverEnv={...base,RESOLVE_RECEIVER_DATABASE_URL,RELAY_SIGNING_SECRET};
    const publisherEnv={...base,RESOLVE_PUBLISHER_DATABASE_URL,RELAY_API_KEY};
    async function startReceiver() {
        const child = fork("scripts/relay/receiver.ts", [], {env:receiverEnv, execArgv: ["--import", "tsx"] });
        await Promise.race([once(child, "message"), once(child, "exit").then(() => { throw new Error("receiver exited before listening"); })]);
        return child;
    }
    const db = database("publisher");
    let receiver = await startReceiver();
    async function stopReceiver() {
        const stopped = once(receiver, "exit");
        receiver.kill();
        await stopped;
    }
    try {
        const receiverDB=database("receiver");
        try {
            // Execute with the actual service logins, rather than assuming grants imply denial.
            for (const client of [db,receiverDB]) {
                await assert.rejects(client`select id from public.tickets limit 1`,{code:"42501"});
                await assert.rejects(client`update public.tickets set subject=subject where false`,{code:"42501"});
                await assert.rejects(client`select id from auth.users limit 1`,{code:"42501"});
                await assert.rejects(client`select id from private.relay_outbox limit 1`,{code:"42501"});
            }
            await assert.rejects(receiverDB`select * from relay_infra.claim_relay_event()`,{code:"42501"});
            await assert.rejects(db`select relay_infra.receive_ticket_notification(gen_random_uuid(),gen_random_uuid())`,{code:"42501"});
        } finally {await receiverDB.end();}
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
        const publisher = (overrides: NodeJS.ProcessEnv = {}) => execFileSync(process.execPath, ["--import", "tsx", "scripts/relay/publisher.ts", "--once"], { env: { ...publisherEnv, ...overrides }, stdio: "inherit" });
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
            const [row] = await db<EventClaim[]>`select * from relay_infra.claim_relay_event()`;
            assert(row);
            return row;
        };
        const results = await Promise.all([db`select * from relay_infra.claim_relay_event()`,db`select * from relay_infra.claim_relay_event()`]);
        assert.equal(results.flat().length,1);
        due(); // first claimant exited before submission
        const lost = await claim();
        const client=new RelayClient({baseUrl:required("RELAY_URL"),apiKey:required("RELAY_API_KEY")});
        const capture = (...args: string[]) => {
            if (process.env.PILOT_RECOVERY_DIR)
                execFileSync("python3", ["tests/relay/recovery.py", ...args], { stdio: "inherit" });
        };
        capture("early");
        const job = await submitEvent(client,lost);
        capture("accepted");
        due(); // Relay accepted; no acknowledgement reached Resolve
        publisher();
        assert.equal(sql("select job_id from " + row), job);
        const [stale] = await db`select relay_infra.finish_relay_event(${event},${lost.claim},${job},null) as ok`;
        assert.equal(stale?.ok,false);
        const endpoint = required("RELAY_URL") + "/v1/jobs/" + job;
        const status = (key: string) => fetch(endpoint, { headers: { Authorization: "Bearer " + key } });
        assert.equal((await status(required("PILOT_OTHER_KEY"))).status, 404);
        assert((await client.list()).jobs.some(j=>j.id===job));
        const cancellable=await client.submit({type:"demo.noop",payload:{},queue:"notifications",delay_seconds:300,idempotency_key:"cancel-probe"});
        assert.equal((await client.cancel(cancellable.id)).status,"cancelled");
        await assert.rejects(client.retry(cancellable.id),{kind:"conflict"});
        let detail;
        for (let i = 0; i < 400; i++) {
            detail=await client.get(job);
            if (detail.status === "succeeded")
                break;
            if (detail.status === "dead")
                throw new Error("Webhook job exhausted attempts");
            await delay(250);
        }
        assert(detail);
        assert.equal(detail.status, "succeeded");
        assert.equal(detail.queue, "notifications");
        assert(detail.attempt_count >= 2);
        capture("late");
        capture("verify", event, ticket, job);
        // A quiet period longer than any operational replay target must not release the receipt.
        sql("update private.relay_receipts set received_at=now()-interval '10 years' where event_id='"+event+"'");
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
        const metrics=await fetch("http://127.0.0.1:55882/metrics").then(r=>r.text());
        assert.match(metrics,/resolve_relay_receiver_duplicates_total 1/);
        assert.match(metrics,/resolve_relay_receiver_expired_signatures_total 1/);
        assert.equal((await fetch("http://127.0.0.1:55882/readyz")).status,200);
        // Beyond explicit business deletion a stale delivery must fail closed.
        // Roll back the deletion so the requester can inspect the original effect.
        sql("begin; delete from public.tickets where id='"+ticket+"'; do $$ begin perform relay_infra.receive_ticket_notification('"+event+"','"+ticket+"'); raise exception 'stale event accepted'; exception when sqlstate '22023' then null; end $$; rollback;");
        const result = await requester.rpc("get_my_ticket", { p_ticket_id: ticket });
        assert.ifError(result.error);
        assert.equal(result.data.messages.filter((m: {
            senderKind: string;
        }) => m.senderKind === "system").length, 1);
        assert.equal(sql("select count(*) from private.relay_receipts where event_id='" + event + "'"), "1");
        console.log(JSON.stringify({ ticket, event, job, attempts: detail.attempt_count, notifications: 1 }));
    }
    finally {
        await db.end();
        await stopReceiver();
    }
}
