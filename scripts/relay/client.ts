// Resolve owns the immutable event-to-job mapping across every replay.
import {RelayClient, type Submission} from "@amgazal/relay-sdk";
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export interface EventClaim {
  event_id:string; event_type:"ticket.created.v1"; payload:{ticket_id:string}; claim:string;
}
export async function submitEvent(client:RelayClient,event:EventClaim):Promise<string> {
  const input:Submission={type:"webhook.deliver",queue:"notifications",idempotency_key:event.event_id,
    payload:{destination:"ticket-events",event_id:event.event_id,event_type:event.event_type,data:event.payload}};
  return (await client.submit(input)).id;
}
