import type { Catalog } from "@/types";
import { Icon } from "./Icon";

export function Landing({
  catalog, description, setDescription, categoryId, setCategoryId,
  device, setDevice, os, setOs, onStart, busy, firstName,
  suggestedFields,
}: {
  catalog: Catalog;
  description: string;
  setDescription: (v: string) => void;
  categoryId: string | null;
  setCategoryId: (v: string) => void;
  device: string;
  setDevice: (v: string) => void;
  os: string;
  setOs: (v: string) => void;
  onStart: () => void;
  busy: boolean;
  firstName: string;
  suggestedFields: Set<string>;
}) {
  return (
    <div className="landing">
      <div className="landing-col">
        <h1 className="display">What's going wrong?</h1>
        <p className="lede">Hi {firstName}. Describe it in your own words. We’ll narrow it down together and bring in IT if you need them.</p>

        <div className="landing-block writebox">
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            maxLength={4000}
            placeholder="My laptop connects to Wi-Fi but websites won't load."
            aria-label="Describe the problem"
          />
        </div>

        <div className="landing-block">
        <p className="label">
          Which of these is closest? {suggestedFields.has("category") ? <span className="suggestion-note">Suggested from your description</span> : null}
        </p>
        <div className="cats">
          {catalog.categories.map((c) => (
            <button
              key={c.id}
              className={`cat${categoryId === c.id ? " on" : ""}`}
              onClick={() => setCategoryId(c.id)}
              aria-pressed={categoryId === c.id}
            >
              <span className="cat-icon"><Icon name={c.icon} size={26} /></span>
              <span className="cat-label">{c.label}</span>
              <span className="cat-hint">{c.hint}</span>
            </button>
          ))}
        </div>

        </div>

        <div className="landing-block context">
          <label className="picker">
            <span>Device</span>
            <select value={device} onChange={(e) => setDevice(e.target.value)}>
              <option value="">Choose device</option>
              {catalog.devices.map((d) => <option key={d}>{d}</option>)}
            </select>
            {suggestedFields.has("device") ? <small className="suggestion-note">Suggested from your description</small> : null}
          </label>
          <label className="picker">
            <span>System</span>
            <select value={os} onChange={(e) => setOs(e.target.value)}>
              <option value="">Choose system</option>
              {catalog.systems.map((s) => <option key={s}>{s}</option>)}
            </select>
            {suggestedFields.has("os") ? <small className="suggestion-note">Suggested from your description</small> : null}
          </label>
        </div>

        <div className="cta">
          <button className="btn btn-primary btn-lg" disabled={!categoryId || !device || !os || busy} onClick={onStart}>
            {busy ? "One moment…" : "Start"}
            {busy ? null : <Icon name="arrow" size={18} />}
          </button>
        </div>
      </div>
    </div>
  );
}
