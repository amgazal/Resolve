export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export interface EventClaim {
    event_id: string;
    event_type: "ticket.created.v1";
    payload: {
        ticket_id: string;
    };
    claim: string;
}
interface Submission {
    type: "webhook.deliver";
    queue: "notifications";
    idempotency_key: string;
    payload: {
        destination: "ticket-events";
        event_id: string;
        event_type: EventClaim["event_type"];
        data: EventClaim["payload"];
    };
}
export class SubmissionError extends Error {
    constructor(readonly transient: boolean, readonly status?: number) { super("Relay submission failed"); }
}
export class RelayClient {
    private readonly endpoint: URL;
    constructor(base: string, private readonly key: string) {
        this.endpoint = new URL("/v1/jobs", base);
        if (!key || this.endpoint.username || this.endpoint.password ||
            !(this.endpoint.protocol === "https:" || (this.endpoint.protocol === "http:" &&
                ["localhost", "127.0.0.1", "[::1]"].includes(this.endpoint.hostname))))
            throw new Error("Invalid Relay configuration");
    }
    async submit(event: EventClaim): Promise<string> {
        const body: Submission = { type: "webhook.deliver", queue: "notifications", idempotency_key: event.event_id,
            payload: { destination: "ticket-events", event_id: event.event_id, event_type: event.event_type, data: event.payload } };
        let response: Response;
        try {
            response = await fetch(this.endpoint, { method: "POST", headers: { Authorization: "Bearer " + this.key, "Content-Type": "application/json" },
                body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(5000) });
        }
        catch {
            throw new SubmissionError(true);
        }
        if (response.status !== 200 && response.status !== 201) {
            await response.body?.cancel();
            throw new SubmissionError([408, 429].includes(response.status) || response.status >= 500, response.status);
        }
        const value: unknown = await response.json();
        if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" || !uuid.test(value.id))
            throw new SubmissionError(true);
        return value.id;
    }
}
