import { setTimeout as delay } from "node:timers/promises";
import { RelayClient, SubmissionError, type EventClaim } from "./client";
import { database, required } from "./database";
const db = database();
const relay = new RelayClient(required("RELAY_URL"), required("RELAY_API_KEY"));
async function publish(): Promise<boolean> {
    const { data, error } = await db.rpc("claim_relay_event");
    if (error)
        throw new Error("claim failed");
    const event: EventClaim | undefined = data[0];
    if (!event)
        return false;
    let job: string | null = null;
    let failure: "permanent" | "transient" | null = null;
    try {
        job = await relay.submit(event);
    }
    catch (err) {
        failure = err instanceof SubmissionError && !err.transient ? "permanent" : "transient";
    }
    const ack = await db.rpc("finish_relay_event", { p_event: event.event_id, p_claim: event.claim, p_job: job, p_failure: failure });
    if (ack.error || !ack.data)
        throw new Error("publication acknowledgement failed");
    console.info(JSON.stringify({ event: event.event_id, result: failure ?? "published", job }));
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
