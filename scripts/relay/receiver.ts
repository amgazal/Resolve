import { createServer, type IncomingMessage } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { database, required } from "./database";
import { uuid } from "./client";
const secret = required("RELAY_SIGNING_SECRET");
if (Buffer.byteLength(secret) < 32)
    throw new Error("Signing secret too short");
const db = database();
async function receive(req: IncomingMessage): Promise<number> {
    if (req.method !== "POST" || req.url !== "/events/tickets")
        return 404;
    const stamp = req.headers["x-relay-timestamp"], id = req.headers["x-relay-event-id"], signature = req.headers["x-relay-signature"];
    if (typeof stamp !== "string" || !/^\d{1,12}$/.test(stamp) || Math.abs(Date.now() / 1000 - Number(stamp)) > 300 ||
        typeof id !== "string" || !uuid.test(id) || typeof signature !== "string" || !/^sha256=[a-f0-9]{64}$/.test(signature))
        return 401;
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
    const { error } = await db.rpc("receive_ticket_notification", { p_event: id, p_ticket: event.data.ticket_id });
    return error ? (error.code === "22023" ? 422 : 503) : 204;
}
const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    let code = 503;
    try {
        code = await receive(req);
    }
    catch { /* A retry can safely repeat a committed receipt. */ }
    res.writeHead(code).end();
});
server.listen(Number(process.env.RECEIVER_PORT ?? 55880), process.env.RECEIVER_HOST ?? "127.0.0.1", () => process.send?.("ready"));
