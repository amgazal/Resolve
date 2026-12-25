import { createServer, type IncomingMessage } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { database, required } from "./database";
import {monitor} from "./monitor";
import { uuid } from "./client";
const secret = required("RELAY_SIGNING_SECRET");
if (Buffer.byteLength(secret) < 32)
    throw new Error("Signing secret too short");
const db = database("receiver");
const metrics=monitor("receiver",async()=>!!(await db`select current_setting('transaction_read_only')='off'
    and has_schema_privilege(current_user,'relay_infra','USAGE')
    and has_function_privilege(current_user,'relay_infra.receive_ticket_notification(uuid,uuid)','EXECUTE') as ok`)[0]?.ok);
async function receive(req: IncomingMessage): Promise<number> {
    if (req.method !== "POST" || req.url !== "/events/tickets")
        return 404;
    const stamp = req.headers["x-relay-timestamp"], id = req.headers["x-relay-event-id"], signature = req.headers["x-relay-signature"];
    if (typeof stamp !== "string" || !/^\d{1,12}$/.test(stamp) ||
        typeof id !== "string" || !uuid.test(id) || typeof signature !== "string" || !/^sha256=[a-f0-9]{64}$/.test(signature))
        return 401;
    if(Math.abs(Date.now()/1000-Number(stamp))>300){metrics.add("expired_signatures_total");return 401;}
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 16384)
            return 413;
        chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const expected = createHmac("sha256", secret).update(stamp + "." + id + ".").update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex")))
        return 401;
    let event;
    try {
        event = JSON.parse(body.toString("utf8"));
    }
    catch {
        return 400;
    }
    if (event?.event_id !== id || event.event_type !== "ticket.created.v1" || Object.keys(event).length !== 3 ||
        typeof event.data?.ticket_id !== "string" || !uuid.test(event.data.ticket_id) || Object.keys(event.data).length !== 1)
        return 400;
    try {
        const [receipt] = await db`select relay_infra.receive_ticket_notification(${id},${event.data.ticket_id}) as created`;
        metrics.add(receipt?.created ? "processed_total":"duplicates_total");
        console.info(JSON.stringify({event:id, ticket:event.data.ticket_id, delivery:receipt?.created ? "processed" : "duplicate"}));
        return 204;
    } catch (error) {
        return error && typeof error==="object" && "code" in error && error.code==="22023" ? 422 : 503;
    }
}
const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    const start=performance.now();
    let code = 503;
    try {
        code = await receive(req);
    }
    catch { /* A retry can safely repeat a committed receipt. */ }
    metrics.add("execution_seconds_sum",(performance.now()-start)/1000);
    metrics.add("execution_seconds_count");
    if(code===401) metrics.add("signature_rejections_total");
    if(code>=500) metrics.add("failures_total");
    res.writeHead(code).end();
});
server.listen(Number(process.env.RECEIVER_PORT ?? 55880), process.env.RECEIVER_HOST ?? "127.0.0.1", () => process.send?.("ready"));

function shutdown() {
    metrics.close();
    server.close(() => { void db.end({ timeout: 5 }); });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
