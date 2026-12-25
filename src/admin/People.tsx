import { useCallback, useEffect, useRef, useState } from "react";
import type { PeopleApi, Person, Role } from "@/types";

const ROLES: Record<Role, string> = { end_user: "Requester", technician: "Technician", admin: "Administrator" };
const STATUS: Record<Person["status"], string> = { active: "Active", invited: "Hasn’t signed in yet", disabled: "Access removed" };

/**
 * Who can use this help desk, and as what. Resolve doesn't send email, so an
 * invitation is a link the administrator passes on however they like.
 */
export function People({ people, currentUserId, flash, onError }: {
  people: PeopleApi; currentUserId: string; flash: (message: string) => void; onError: (message: string) => void;
}) {
  const [list, setList] = useState<Person[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<{ fullName: string; email: string; role: Role }>({ fullName: "", email: "", role: "end_user" });
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  const linkField = useRef<HTMLInputElement>(null);
  const load = useCallback(() => people.getPeople().then(setList), [people]);
  useEffect(() => { load().catch((e: Error) => onError(e.message)); }, [load, onError]);
  useEffect(() => { if (link) linkField.current?.focus(); }, [link]);

  async function act(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await work(); await load(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  }

  return <div>
    <header className="desk-head"><div><h1 className="col-title">People</h1>
      <p className="hint">Requesters ask for help. Technicians also work the IT desk. Administrators can edit questions and manage people.</p></div></header>

    <form className="people-form" onSubmit={(event) => {
      event.preventDefault();
      void act(async () => { const url = await people.invitePerson(form); setLink({ name: form.fullName, url }); setForm({ fullName: "", email: "", role: "end_user" }); });
    }}>
      <label className="field"><span className="label">Name</span>
        <input required maxLength={120} autoComplete="off" value={form.fullName} disabled={busy} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></label>
      <label className="field"><span className="label">Work email</span>
        <input required type="email" autoComplete="off" value={form.email} disabled={busy} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
      <label className="field"><span className="label">Role</span>
        <select value={form.role} disabled={busy} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
          {Object.entries(ROLES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <button className="btn btn-primary" disabled={busy}>Invite</button>
    </form>

    {link ? <div className="link-box" role="group" aria-label={`Link for ${link.name}`}>
      <p><strong>Send this link to {link.name}.</strong> They use it to choose a password. It works once and expires in 7 days.</p>
      <input ref={linkField} readOnly aria-label="Link to send" value={link.url} onFocus={(e) => e.target.select()} />
      <button className="btn" onClick={() => { navigator.clipboard.writeText(link.url).then(() => flash("Link copied"), () => linkField.current?.select()); }}>Copy link</button>
      <button className="btn btn-plain" onClick={() => setLink(null)}>Done</button>
    </div> : null}

    {!list ? <div className="loading" role="status">Loading people…</div> : <div className="tablecard"><table className="people">
      <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Access</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
      <tbody>{list.map((p) => <tr key={p.id}>
        <td><strong>{p.fullName}{p.id === currentUserId ? " (you)" : ""}</strong><span className="hint">{p.email}</span></td>
        <td><select aria-label={`Role for ${p.fullName}`} value={p.role} disabled={busy || p.id === currentUserId}
          onChange={(e) => { const role = e.target.value as Role; void act(async () => { await people.updatePerson(p.id, { role }); flash(`${p.fullName} is now ${role === "admin" ? "an administrator" : `a ${ROLES[role].toLowerCase()}`}`); }); }}>
          {Object.entries(ROLES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></td>
        <td>{STATUS[p.status]}</td>
        <td>{p.id === currentUserId ? null : <div className="row">
          {p.status !== "disabled" ? <button className="btn btn-plain" disabled={busy} aria-label={`${p.status === "invited" ? "New link" : "Reset password"} for ${p.fullName}`}
            onClick={() => void act(async () => { setLink({ name: p.fullName, url: await people.newLink(p.id) }); })}>{p.status === "invited" ? "New link" : "Reset password"}</button> : null}
          <button className="btn btn-plain" disabled={busy} aria-label={`${p.status === "disabled" ? "Restore" : "Remove"} access for ${p.fullName}`}
            onClick={() => {
              const disabled = p.status !== "disabled";
              if (disabled && !window.confirm(`Remove ${p.fullName}’s access? They’ll be signed out. Their requests are kept.`)) return;
              void act(async () => { await people.updatePerson(p.id, { disabled }); flash(disabled ? "Access removed" : "Access restored"); });
            }}>{p.status === "disabled" ? "Restore access" : "Remove access"}</button>
        </div>}</td>
      </tr>)}</tbody></table></div>}
  </div>;
}
