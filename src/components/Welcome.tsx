import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { request } from "@/api/serverApi";

/** The two screens someone can reach on a self-hosted Resolve before they have a password. */

const LINK = /^#\/welcome\/([\w-]{20,200})$/;
export const readWelcomeLink = (hash: string) => LINK.exec(hash)?.[1] ?? null;

const RULE = "At least 12 characters. A few unrelated words work well.";

export function NewPassword({ value, onChange, label = "Choose a password" }: { value: string; onChange: (v: string) => void; label?: string }) {
  return <label className="field"><span className="label">{label}</span>
    <input type="password" autoComplete="new-password" required minLength={12} maxLength={200} aria-describedby="password-rule" value={value} onChange={(e) => onChange(e.target.value)} />
    <span id="password-rule" className="hint">{RULE}</span></label>;
}

function useSubmit(work: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return { busy, error, submit: async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try { await work(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  } };
}

function Screen({ title, lede, children }: { title: string; lede: string; children?: ReactNode }) {
  return <div className="landing-col signin"><h1 className="display">{title}</h1><p className="lede">{lede}</p>{children}</div>;
}

export function SetUp({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ organization: "", fullName: "", email: "", password: "", code: "" });
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const { busy, error, submit } = useSubmit(async () => { await request("POST", "setup", form); onDone(); });
  return <Screen title="Set up Resolve" lede="This creates your help desk and makes you its first administrator. You can invite everyone else afterwards.">
    <form className="signin-form" onSubmit={submit}>
      <label className="field"><span className="label">Setup code</span>
        <input required autoComplete="off" value={form.code} onChange={(e) => set("code")(e.target.value)} aria-describedby="code-help" />
        <span id="code-help" className="hint">It is printed in Resolve’s server log, so only someone who runs the server can do this.</span></label>
      <label className="field"><span className="label">Organization name</span>
        <input required maxLength={120} autoComplete="organization" value={form.organization} onChange={(e) => set("organization")(e.target.value)} /></label>
      <label className="field"><span className="label">Your name</span>
        <input required maxLength={120} autoComplete="name" value={form.fullName} onChange={(e) => set("fullName")(e.target.value)} /></label>
      <label className="field"><span className="label">Work email</span>
        <input required type="email" autoComplete="username" value={form.email} onChange={(e) => set("email")(e.target.value)} /></label>
      <NewPassword value={form.password} onChange={set("password")} />
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? "Setting up…" : "Create the help desk"}</button>
    </form>
  </Screen>;
}

export function Welcome({ token, onDone, onLeave }: { token: string; onDone: () => void; onLeave: () => void }) {
  const [person, setPerson] = useState<{ fullName: string; email: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const { busy, error, submit } = useSubmit(async () => { await request("POST", "invitation/accept", { token, password }); onDone(); });
  useEffect(() => {
    let active = true;
    request<{ fullName: string; email: string }>("POST", "invitation", { token })
      .then((p) => { if (active) setPerson(p); }).catch((e: Error) => { if (active) setProblem(e.message); });
    return () => { active = false; };
  }, [token]);
  if (problem) return <Screen title="This link doesn’t work" lede={problem}><div className="row"><button className="btn" onClick={onLeave}>Go to sign in</button></div></Screen>;
  if (!person) return <div className="loading" role="status">Checking your link…</div>;
  return <Screen title={`Welcome, ${person.fullName.split(" ")[0]}`} lede={`Choose a password for ${person.email}. You’ll use both to sign in.`}>
    <form className="signin-form" onSubmit={submit}>
      <input type="email" hidden readOnly autoComplete="username" value={person.email} />
      <NewPassword value={password} onChange={setPassword} />
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? "Saving…" : "Save and continue"}</button>
    </form>
  </Screen>;
}
