import { useState } from "react";
import type { PeopleApi, Profile } from "@/types";
import { NewPassword } from "./Welcome";
import { useUnsavedChanges } from "@/unsaved";

export function Account({ profile, people, flash }: { profile: Profile; people: PeopleApi; flash: (message: string) => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUnsavedChanges(Boolean(current || next));
  return <div className="landing-col">
    <h1 className="col-title">Your account</h1>
    <p className="lede">{profile.fullName}, {profile.email}</p>
    <section className="account-part">
      <h2 className="said"><strong>Change your password</strong></h2>
      <p className="hint">You’ll stay signed in here and be signed out everywhere else.</p>
      <form className="account-form" onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true); setError(null);
        try { await people.changePassword(current, next); setCurrent(""); setNext(""); flash("Password changed"); }
        catch (e) { setError((e as Error).message); } finally { setBusy(false); }
      }}>
        <input type="email" hidden readOnly autoComplete="username" value={profile.email} />
        <label className="field"><span className="label">Current password</span>
          <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
        <NewPassword label="New password" value={next} onChange={setNext} />
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
      </form>
    </section>
  </div>;
}
