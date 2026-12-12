import { setTimeout as delay } from "node:timers/promises";
import {RelayClient,RelayError} from "@amgazal/relay-sdk";
import {submitEvent,type EventClaim} from "./client";
import {monitor} from "./monitor";
import { database, required } from "./database";
const db = database("publisher");
const relay = new RelayClient({baseUrl:required("RELAY_URL"), apiKey:required("RELAY_API_KEY")});
const metrics = monitor("publisher", async () => !!(await db`
    select has_schema_privilege(current_user,'relay_infra','USAGE')
       and has_function_privilege(current_user,'relay_infra.claim_relay_event()','EXECUTE')
       and has_function_privilege(current_user,'relay_infra.finish_relay_event(uuid,uuid,uuid,text)','EXECUTE')
       and has_function_privilege(current_user,'relay_infra.outbox_status()','EXECUTE')
       and current_setting('transaction_read_only')='off' as ok`)[0]?.ok,
    async()=> (await db`select * from relay_infra.outbox_status()`)[0] ?? {});
async function publish(): Promise<boolean> {
    const [event] = await db<EventClaim[]>`select * from relay_infra.claim_relay_event()`;
    if (!event)
        return false;
    let job: string | null = null;
    let failure: "permanent" | "transient" | null = null;
    const start=performance.now();
    try {
        job = await submitEvent(relay,event);
    }
    catch (err) {
        failure = err instanceof RelayError && err.status !== undefined && err.status < 500 && ![408,429].includes(err.status) ? "permanent" : "transient";
        metrics.add("submission_failures_total");
    }
    metrics.add("submission_seconds_sum",(performance.now()-start)/1000);
    metrics.add("submission_seconds_count");
    const [ack] = await db`select relay_infra.finish_relay_event(${event.event_id},${event.claim},${job},${failure}) as ok`;
    if (!ack?.ok)
        throw new Error("publication acknowledgement failed");
    if(job) metrics.add("published_total");
    console.info(JSON.stringify({ event: event.event_id, ticket: event.payload.ticket_id, result: failure ?? "published", job }));
    return true;
}
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });
do {
    try {
        const worked = await publish();
        if (process.argv.includes("--once"))
            break;
        if (!worked)
            await delay(500);
    }
    catch {
        console.error("Publisher database operation failed");
        if (process.argv.includes("--once")) {
            process.exitCode = 1;
            break;
        }
        await delay(1000);
    }
} while (!stopping);

metrics.close();
await db.end();
