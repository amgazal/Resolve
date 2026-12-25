import { useState } from "react";
import { api } from "@/api";
import { span, type Pattern } from "./patterns";

export function PatternAlert({ pattern, selected, onSelect, onSent, onError }: {
  pattern: Pattern;
  selected: boolean;
  onSelect: () => void;
  onSent: (count: number) => void;
  onError: (message: string) => void;
}) {
  const [writing, setWriting] = useState(false);
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(pattern.ids);
  const [sending, setSending] = useState(false);
  async function send() {
    setSending(true);
    const failed: string[] = [];
    for (const id of pending) {
      try { await api.sendTicketMessage(id, body); }
      catch { failed.push(id); }
    }
    setSending(false);
    const reached = pending.length - failed.length;
    // Keep only the tickets that still need it, so trying again cannot repeat a message.
    if (failed.length) { setPending(failed); onError(`Sent to ${reached}. ${failed.length} did not go through. Send again to retry only those.`); }
    else { setPending(pattern.ids); setWriting(false); setBody(""); onSent(reached); }
  }
  return (
    <section className="pattern" aria-label={`Possible shared problem: ${pattern.label}`}>
      <div>
        <h2 className="pattern-title">{pattern.people} people reported the same thing within {span(pattern)}</h2>
        <p>{pattern.category}: {pattern.label}. One cause may be behind all of them.</p>
      </div>
      <div className="row">
        <button className="btn" aria-pressed={selected} onClick={onSelect}>{selected ? "Show all tickets" : "Show these tickets"}</button>
        <button className="btn" aria-expanded={writing} onClick={() => setWriting(!writing)}>Update everyone</button>
      </div>
      {writing ? (
        <form className="pattern-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <label htmlFor={`update-${pattern.ids[0]}`}>Message to all {pattern.ids.length} requesters</label>
          <textarea id={`update-${pattern.ids[0]}`} rows={3} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} disabled={sending} placeholder="We found a network fault on the third floor and expect it back by 2 pm." />
          <p className="hint">Each person sees it in their own request. Unassigned tickets become yours.</p>
          <button className="btn btn-primary" disabled={sending || !body.trim()}>{sending ? "Sending…" : `Send to ${pending.length}`}</button>
        </form>
      ) : null}
    </section>
  );
}
