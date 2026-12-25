import { RelayClient, RelayError, RelayWorker } from "@amgazal/relay-sdk";
import { setTimeout as delay } from "node:timers/promises";
import type { Sql } from "./database";

/**
 * Background work, run by Relay.
 *
 * Creating a ticket also writes an outbox row in the same transaction. The
 * publisher below turns each row into Relay jobs, using the event's ID as the
 * idempotency key, so a crash at any point can repeat a submission but never
 * lose or double it. Relay then holds the jobs, retries them and hands them
 * back to the worker here.
 */
const TICKET_CREATED = "resolve.ticket-created";
const FOLLOW_UP = "resolve.follow-up";
const CLEAN_UP = "resolve.clean-up";
const QUEUE = "resolve";

export interface JobOptions { url: string; key: string; followUpMinutes: number; log: (event: string, detail?: object) => void }

export function startJobs(sql: Sql, { url, key, followUpMinutes, log }: JobOptions) {
  const relay = new RelayClient({ baseUrl: url, apiKey: key, allowInsecureHttp: true });
  const stopping = new AbortController();
  let healthy = false;

  async function publishOne(): Promise<boolean> {
    const [event] = await sql`select event_id,payload,claim from relay_infra.claim_relay_event()`;
    if (!event) return false;
    let job: string | null = null, failure: string | null = null;
    try {
      job = (await relay.submit({ type: TICKET_CREATED, queue: QUEUE, payload: { event: event.event_id, ticket: event.payload.ticket_id }, idempotency_key: event.event_id, max_attempts: 10 })).id;
      if (followUpMinutes) await relay.submit({ type: FOLLOW_UP, queue: QUEUE, payload: { ticket: event.payload.ticket_id }, delay_seconds: Math.round(followUpMinutes * 60), idempotency_key: `${event.event_id}:follow-up`, max_attempts: 10 });
      healthy = true;
    } catch (error) {
      job = null;
      const status = error instanceof RelayError ? error.status : undefined;
      failure = status && status < 500 && status !== 408 && status !== 429 ? "permanent" : "transient";
      healthy = false;
      log("submission failed", { kind: (error as RelayError).kind, retry: failure === "transient" });
    }
    await sql`select relay_infra.finish_relay_event(${event.event_id},${event.claim},${job},${failure})`;
    return failure === null;
  }

  async function publish() {
    while (!stopping.signal.aborted) {
      let worked = false;
      try { worked = await publishOne(); } catch { log("outbox unavailable"); }
      if (!worked) await delay(1000, undefined, { signal: stopping.signal }).catch(() => {});
    }
  }

  const handlers = {
    [TICKET_CREATED]: async ({ event, ticket }: { event: string; ticket: string }) => {
      const [row] = await sql`select relay_infra.receive_ticket_notification(${event},${ticket}) as sent`;
      return { sent: row!.sent };
    },
    [FOLLOW_UP]: async ({ ticket }: { ticket: string }) => {
      const [row] = await sql`select relay_infra.follow_up_ticket(${ticket}) as raised`;
      if (row!.raised) log("unattended ticket raised", { ticket });
      return { raised: row!.raised };
    },
    [CLEAN_UP]: async () => {
      const sessions = await sql`delete from auth.sessions where expires_at<now()`;
      await sql`delete from auth.failures where at<now()-interval '1 day'`;
      await sql`delete from auth.invitations where expires_at<now()`;
      // Uploads whose message was never sent.
      const images = await sql`with old as (delete from ticket_attachments where message_id is null and created_at<now()-interval '1 day' returning object_path)
        delete from storage.objects o using old where o.bucket_id='ticket-attachments' and o.name=old.object_path`;
      return { sessions: sessions.count, images: images.count };
    },
  };

  let worker: RelayWorker | undefined;
  async function work() {
    while (!stopping.signal.aborted) {
      try {
        const { schedules } = await relay.schedules({ limit: 100 });
        if (!schedules.some((s) => s.name === CLEAN_UP)) await relay.createSchedule({ name: CLEAN_UP, cron: "17 3 * * *", type: CLEAN_UP, queue: QUEUE, payload: {} }).catch((e) => { if (e.kind !== "conflict") throw e; });
        healthy = true;
        worker = new RelayWorker(relay, handlers, { queues: [QUEUE], concurrency: 4, name: `resolve-${process.pid}`, onError: (error, job) => { if (!job) healthy = false; log("job failed", { job: job?.id, type: job?.type, message: job ? error.message : (error as RelayError).kind }); } });
        await worker.run();
      } catch (error) {
        healthy = false;
        log("relay unavailable", { kind: (error as RelayError).kind });
        await delay(3000, undefined, { signal: stopping.signal }).catch(() => {});
      }
    }
  }

  const running = Promise.all([publish(), work()]);
  return {
    healthy: () => healthy,
    async stop() { stopping.abort(); await worker?.stop(10_000); await running; },
  };
}
