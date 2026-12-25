import { useState } from "react";
import { usingLiveBackend } from "@/api";
import { Icon } from "./Icon";

/**
 * Sign-in exists because the role is a database fact now. Which account
 * you use decides what you can see, and no amount of clicking around the
 * interface changes that.
 */
export function SignIn({
  onSubmit, busy,
}: {
  onSubmit: (email: string, password: string) => void;
  busy: boolean;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  if (!usingLiveBackend) return (
    <div className="landing"><div className="landing-col signin">
      <h1 className="display">Explore Resolve as</h1>
      <p className="lede">An IT help desk that asks the right questions first, so a problem is either fixed on the spot or arrives with its history attached.</p>
      <div className="persona-list">
        {[
          ["Requester", "maya", "Describe a problem and try a guided fix."],
          ["IT Technician", "jordan", "Review tickets with the diagnostic history attached."],
          ["Administrator", "sam", "Edit and publish a version of the questions."],
        ].map(([role, name, detail]) => (
          <button className="persona" key={name} disabled={busy}
            onClick={() => onSubmit(`${name}@northgate.test`, "")}>
            <strong>{role}</strong><span>{detail}</span><Icon name="arrow" size={24} />
          </button>
        ))}
      </div>
      <p className="hint">Demo data resets when you reload. Switch roles from the header.</p>
    </div></div>
  );

  return (
    <div className="landing">
      <div className="landing-col signin">
        <h1 className="display">Sign in</h1>
        <p className="lede">Use your work account to get help or to run the IT desk.</p>

        <form
          className="signin-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && email.trim() && password) {
              onSubmit(email.trim(), password);
            }
          }}
        >
          <label className="field">
            <span className="label">Work email</span>
            <input
              type="email" value={email} autoComplete="username"
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
            />
          </label>

            <label className="field">
              <span className="label">Password</span>
              <input
                type="password" value={password} autoComplete="current-password"
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>

          <button
            className="btn btn-primary btn-lg"
            disabled={busy || !email.trim() || !password}
            type="submit"
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>


      </div>
    </div>
  );
}
