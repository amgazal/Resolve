import { useCallback, useEffect, useRef, useState } from "react";
import type { Catalog, Profile, SessionState } from "@/types";
import { AUTH_EXPIRED_EVENT } from "@/api/authEvents";
import { confirmLeave } from "@/unsaved";
import { api, usingLiveBackend, usingServer } from "@/api";
import { getSessionInfo } from "@/api/serverApi";
import { Account } from "@/components/Account";
import { Mark } from "@/components/Mark";
import { SetUp, Welcome, readWelcomeLink } from "@/components/Welcome";
import { People } from "@/admin/People";

import { useImageDraft } from "@/components/ImageDraft";
import { MyRequests } from "@/components/MyRequests";
import { Trail } from "@/components/Trail";
import { SignIn } from "@/components/SignIn";
import { Landing } from "@/components/Landing";
import { Diagnose } from "@/components/Diagnose";
import { Fix } from "@/components/Fix";
import { Escalate } from "@/components/Escalate";
import { Resolved, Sent } from "@/components/Closing";
import { ITDesk } from "@/technician/ITDesk";
import { TreeEditor } from "@/admin/TreeEditor";
import { categoryForSuggestion, inferDescription } from "@/api/inference";

import { noteWithCheck, type DeviceCheck } from "@/support/deviceCheck";

import "@/styles/resolve.css";

type Surface = "support" | "desk" | "editor" | "requests" | "people" | "account";
type Stage = "landing" | "diagnose" | "fix" | "escalate" | "resolved" | "sent";

const ACTIVE_SESSION_KEY = "resolve.activeSessionId";

function readActiveSession(): string | null {
  try { return window.localStorage.getItem(ACTIVE_SESSION_KEY); }
  catch { return null; }
}
function storeActiveSession(id: string | null) {
  try {
    if (id) window.localStorage.setItem(ACTIVE_SESSION_KEY, id);
    else window.localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch { /* Storage may be blocked; the current flow still works in memory. */ }
}

function stageForSession(session: SessionState): Stage {
  if (session.status === "resolved") return "resolved";
  if (session.status === "escalated" || session.status === "abandoned") return "landing";
  if (session.node) return "diagnose";
  if (session.diagnosis) {
    const failed = session.attempts.filter((a) => a.outcome === "failed").length;
    return failed >= session.diagnosis.steps.length ? "escalate" : "fix";
  }
  return "landing";
}

export default function App() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [checking, setChecking] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [welcome, setWelcome] = useState(() => usingServer ? readWelcomeLink(window.location.hash) : null);
  const [surface, setSurface] = useState<Surface>("support");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const actionLock = useRef(false);
  const authGeneration = useRef(0);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [restoring, setRestoring] = useState(usingLiveBackend);
  const [restoreError, setRestoreError] = useState(false);
  const [restoreRetry, setRestoreRetry] = useState(0);

  const [stage, setStage] = useState<Stage>("landing");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [device, setDevice] = useState("");
  const [os, setOs] = useState("");
  const manualFields = useRef(new Set<"category" | "device" | "os">());
  const automaticSuggestions = useRef({ category: "", device: "", os: "" });
  const [suggestedFields, setSuggestedFields] = useState(new Set<string>());
  const [session, setSession] = useState<SessionState | null>(null);
  const [note, setNote] = useState("");
  const [check, setCheck] = useState<DeviceCheck | null>(null);
  const [includeCheck, setIncludeCheck] = useState(true);
  const images = useImageDraft();
  const [sentTicketId, setSentTicketId] = useState<string | null>(null);
  const [imageFailure, setImageFailure] = useState(false);
  const imageClear = useRef(images.clear); imageClear.current = images.clear;
  const [reference, setReference] = useState<string | null>(null);

  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const flash = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);
  useEffect(() => () => {
    window.clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => {
    const expired = () => {
      authGeneration.current++;
      imageClear.current(); setImageFailure(false); setSentTicketId(null);
      setProfile(null); setCatalog(null); setSession(null); setStage("landing");
      setSurface("support"); setRestoring(false); setRestoreError(false);
      setError("Your session has ended. Sign in again to continue.");
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, expired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, expired);
  }, []);

  /* ------------------------------- session ------------------------------ */

  useEffect(() => {
    let active = true;
    const generation = authGeneration.current;
    (usingServer ? getSessionInfo().then(info => { if (active) setNeedsSetup(info.setup); return info.person; }) : api.getProfile())
      .then(value => { if (active && generation === authGeneration.current) setProfile(value); })
      .catch(() => { if (active && generation === authGeneration.current) setProfile(null); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!profile || profile.role === "unprovisioned") { setCatalog(null); return; }
    let cancelled = false;
    setCatalogError(false);
    api.getCatalog()
      .then((c) => {
        if (cancelled) return;
        setCatalog(c);
      })
      .catch(() => { if (!cancelled) setCatalogError(true); });
    return () => { cancelled = true; };
  }, [profile, catalogRetry]);

  useEffect(() => {
    if (!catalog) return;
    const next = inferDescription(description);
    const nextCategory = categoryForSuggestion(catalog, next.categorySlug) ?? "";
    const suggestions = { category: nextCategory, device: next.device ?? "", os: next.operatingSystem ?? "" };
    const changed = new Set<string>();
    if (!manualFields.current.has("category") && (!categoryId || categoryId === automaticSuggestions.current.category)) {
      setCategoryId(nextCategory || null);
      if (nextCategory) changed.add("category");
    }
    if (!manualFields.current.has("device") && (!device || device === automaticSuggestions.current.device)) {
      setDevice(suggestions.device);
      if (suggestions.device) changed.add("device");
    }
    if (!manualFields.current.has("os") && (!os || os === automaticSuggestions.current.os)) {
      setOs(suggestions.os);
      if (suggestions.os) changed.add("os");
    }
    automaticSuggestions.current = suggestions;
    setSuggestedFields(changed);
  }, [catalog, description]);

  // The live backend can resume an unfinished diagnosis after a refresh.
  // Demo mode intentionally stays ephemeral, so a stale mock id is never restored.
  useEffect(() => {
    if (!profile || profile.role === "unprovisioned" || !usingLiveBackend) return;
    const id = readActiveSession();
    if (!id) { setRestoring(false); return; }
    setRestoring(true); setRestoreError(false);

    let cancelled = false;
    api.getSession(id)
      .then((restored) => {
        if (cancelled) return;
        if (restored.status === "escalated" || restored.status === "abandoned") {
          storeActiveSession(null);
          return;
        }
        setSession(restored);
        setStage(stageForSession(restored));
      })
      .catch(() => { if (!cancelled) setRestoreError(true); })
      .finally(() => { if (!cancelled) setRestoring(false); });

    return () => { cancelled = true; };
  }, [profile, restoreRetry]);

  useEffect(() => {
    if (!usingLiveBackend) return;
    if (session?.status === "in_progress") {
      storeActiveSession(session.id);
    } else if (session) {
      storeActiveSession(null);
    }
  }, [session]);

  const run = useCallback(async <T,>(fn: () => Promise<T>, allowSignOut = false): Promise<T | undefined> => {
    if (actionLock.current) return undefined;
    actionLock.current = true;
    const generation = authGeneration.current;
    setBusy(true);
    setError(null);
    try { const value = await fn(); return allowSignOut || generation === authGeneration.current ? value : undefined; }
    catch (e) { setError((e as Error).message); return undefined; }
    finally { actionLock.current = false; setBusy(false); }
  }, []);

  const isStaff = profile?.role === "technician" || profile?.role === "admin";
  const isAdmin = profile?.role === "admin";

  /* -------------------------------- flow -------------------------------- */

  const failedSoFar = session?.attempts.filter((a) => a.outcome === "failed").length ?? 0;

  async function start() {
    if (!categoryId) return;
    const s = await run(() => api.startSession({
      categoryId, description, device, operatingSystem: os,
    }));
    if (s) { setSession(s); setStage(stageForSession(s)); }
  }

  async function choose(optionId: string) {
    if (!session) return;
    const s = await run(() => api.answer(session.id, optionId));
    if (!s) return;
    setSession(s);
    if (s.diagnosis) {
      setStage("fix");
    }
  }

  async function undo() {
    if (!session) return;
    if (session.attempts.length && !window.confirm("Change your last answer? Troubleshooting results for this diagnosis will be cleared so IT receives an accurate report.")) return;
    const s = await run(() => api.undoLastAnswer(session.id));
    if (s) { setSession(s); setStage(stageForSession(s)); }
  }

  async function mark(outcome: "fixed" | "failed") {
    if (!session?.diagnosis) return;
    const step = session.diagnosis.steps[failedSoFar];
    if (!step) return;
    const s = await run(() => api.recordAttempt(session.id, step.id, outcome));
    if (!s) return;
    setSession(s);
    if (outcome === "fixed") setStage("resolved");
    else if (failedSoFar + 1 >= (s.diagnosis?.steps.length ?? 0)) setStage("escalate");
  }

  async function saveDetails(details: { description: string; device: string; operatingSystem: string }) {
    if (!session) return false;
    const saved = await run(() => api.updateSessionDetails(session.id, details));
    if (!saved) return false;
    setSession(saved); setDescription(saved.description); setDevice(saved.device ?? details.device); setOs(saved.operatingSystem ?? details.operatingSystem);
    return true;
  }

  async function retryImages() {
    if (!sentTicketId || !images.images.length) return false;
    const sent = await run(async () => { await api.sendTicketMessage(sentTicketId, "Supporting screenshots / photos for my request.", false, images.images); return true; });
    if (sent) { images.clear(); setImageFailure(false); }
    return Boolean(sent);
  }

  async function send() {
    if (!session || images.busy) return;
    const result = await run(async () => {
      const ticket = await api.escalate(session.id, noteWithCheck(note, includeCheck ? check : null));
      // Ticket creation is authoritative and must survive any later image failure.
      let failed = false;
      if (images.images.length) {
        try { await api.sendTicketMessage(ticket.id, "Supporting screenshots / photos for my request.", false, images.images); }
        catch { failed = true; }
      }
      return { ticket, failed };
    });
    if (result) {
      storeActiveSession(null);
      setSession(current => current ? { ...current, status: "escalated" } : current);
      setSentTicketId(result.ticket.id); setImageFailure(result.failed);
      if (!result.failed) images.clear();
      setReference(result.ticket.reference); setStage("sent");
    }
  }

  function clearFlow() {
    storeActiveSession(null);
    images.clear(); setSentTicketId(null); setImageFailure(false);
    setStage("landing"); setDescription(""); setCategoryId(null); setSession(null);
    setNote(""); setReference(null); setCheck(null); setIncludeCheck(true);
    manualFields.current.clear(); automaticSuggestions.current = { category: "", device: "", os: "" }; setSuggestedFields(new Set());
  }

  async function restart() {
    if (session?.status === "in_progress" && !window.confirm("Start over with a different category? Your current answers, troubleshooting results, notes, and selected images will be cleared.")) return;
    if (session?.status === "in_progress") {
      const abandoned = await run(async () => {
        await api.abandonSession(session.id);
        return true;
      });
      if (!abandoned) return;
    }
    clearFlow();
  }

  async function signIn(email: string, password: string) {
    const p = await run(() => api.signIn(email, password));
    if (p) { setProfile(p); setSurface(!usingLiveBackend && p.role === "admin" ? "editor" : !usingLiveBackend && p.role === "technician" ? "desk" : "support"); flash(`Signed in as ${p.fullName}`); }
  }

  function leaveWelcome() {
    setWelcome(null);
    window.history.replaceState(null, "", window.location.pathname);
  }

  /** After setup or an invitation, the server has already signed this person in. */
  async function enter() {
    leaveWelcome();
    const p = await run(() => api.getProfile());
    if (p) { clearFlow(); setProfile(p); setSurface(p.role === "admin" && api.people ? "people" : "support"); }
  }

  async function signOut() {
    if (!confirmLeave()) return;
    const signedOut = await run(async () => { await api.signOut(); return true; }, true);
    if (signedOut) { setError(null); setRestoreError(false); setProfile(null); clearFlow(); setSurface("support"); }
  }

  /* ------------------------------- render ------------------------------- */

  const views: [Surface, string][] = [
    ["support", "Get help"], ["requests", "My requests"],
    ...(isStaff ? [["desk", "IT desk"] as [Surface, string]] : []),
    ...(isAdmin ? [["editor", "Questions"] as [Surface, string]] : []),
    ...(isAdmin && api.people ? [["people", "People"] as [Surface, string]] : []),
    ...(usingServer ? [["account", "Account"] as [Surface, string]] : []),
  ];
  const organization = usingLiveBackend ? profile?.organization : "Northgate IT";

  if (checking) return <div className="rsv"><div className="loading">One moment…</div></div>;

  return (
    <div className="rsv">
      <header className="masthead"><div className="masthead-in">
        <div className="wordmark">
          <Mark />
          <span className="wordmark-name">Resolve</span>
          {organization ? <span className="wordmark-org">{organization}</span> : null}
        </div>

        {profile ? (
          <div className="masthead-right">
            {profile.role !== "unprovisioned" ? (
              <div className="switch" role="group" aria-label="Choose a view">
                {views.map(([id, label]) => <button key={id} disabled={busy || images.busy} aria-pressed={surface === id} className={surface === id ? "on" : ""}
                  onClick={() => { if ((surface !== id || id === "requests") && confirmLeave()) setSurface(id); }}>{label}</button>)}
              </div>
            ) : null}
            <button className="who-btn" onClick={() => void signOut()} aria-label={`Sign out ${profile.fullName}`} disabled={busy}>
              {usingLiveBackend ? "Sign out" : "Switch role"}
            </button>
          </div>
        ) : null}
      </div></header>

      {error ? (
        <div className="banner" role="alert">
          <span>{error}</span>
          {usingLiveBackend && session ? <button className="btn btn-plain btn-sm" disabled={busy} onClick={async () => {
            const restored = await run(() => api.getSession(session.id));
            if (restored) { setSession(restored); setStage(stageForSession(restored)); }
          }}>Reload saved progress</button> : null}
          <button className="btn btn-plain btn-sm" onClick={() => setError(null)}>Dismiss</button>
        </div>
      ) : null}

      <main className="page">
        {welcome ? <Welcome token={welcome} onDone={() => void enter()} onLeave={leaveWelcome} />
        : !profile && needsSetup ? <SetUp onDone={() => { setNeedsSetup(false); void enter(); }} />
        : !profile ? (
          <SignIn onSubmit={signIn} busy={busy} />
        ) : profile.role === "unprovisioned" ? (
          <div className="empty"><h1 className="col-title">Your account is awaiting access.</h1>
            <p>Your account has not been provisioned yet. Ask your IT administrator to add you to your organization.</p>
            <button className="btn" disabled={busy} onClick={async () => { const p = await run(() => api.getProfile()); if (p) setProfile(p); }}>Check access</button>
          </div>
        ) : restoreError ? (
          <div className="empty" role="alert"><p>We couldn't restore your support session. Retry, sign in again, or start a new request.</p>
            <button className="btn" onClick={() => setRestoreRetry((n) => n + 1)}>Retry</button>
            <button className="btn" onClick={() => { clearFlow(); setRestoreError(false); }}>Start a new request</button>
          </div>
        ) : restoring ? <div className="loading" role="status">Restoring your support session…</div>
        : catalogError ? <div className="empty" role="alert"><p>We couldn't load the categories.</p><button className="btn" onClick={() => setCatalogRetry((n) => n + 1)}>Retry</button></div>
        : surface === "account" && api.people ? <Account profile={profile} people={api.people} flash={flash} />
        : surface === "people" && isAdmin && api.people ? <People people={api.people} currentUserId={profile.id} flash={flash} onError={setError} />
        : surface === "desk" && isStaff ? (
          <ITDesk currentUserId={profile.id} flash={flash} onError={setError} />
        ) : surface === "requests" ? <MyRequests initialSelected={sentTicketId} pendingImages={imageFailure && sentTicketId ? { ticketId: sentTicketId, draft: images, retry: retryImages } : undefined} /> : surface === "editor" && isAdmin ? (
          catalog
            ? <TreeEditor categories={catalog.categories} flash={flash} onError={setError} />
            : <div className="loading">Loading categories…</div>
        ) : !catalog ? (
          <div className="loading">Getting things ready…</div>
        ) : stage === "landing" ? (
          <Landing
            catalog={catalog}
            firstName={profile.fullName.split(" ")[0] ?? ""}
            description={description} setDescription={setDescription}
            categoryId={categoryId} setCategoryId={(value) => { manualFields.current.add("category"); setSuggestedFields(current => { const next = new Set(current); next.delete("category"); return next; }); setCategoryId(value); }}
            device={device} setDevice={(value) => { manualFields.current.add("device"); setSuggestedFields(current => { const next = new Set(current); next.delete("device"); return next; }); setDevice(value); }}
            os={os} setOs={(value) => { manualFields.current.add("os"); setSuggestedFields(current => { const next = new Set(current); next.delete("os"); return next; }); setOs(value); }}
            suggestedFields={suggestedFields}
            onStart={start} busy={busy}
          />
        ) : stage === "resolved" && session ? (
          <Resolved session={session} onDone={restart} />
        ) : stage === "sent" && reference && session ? (
          <Sent
            reference={reference} session={session} imageFailure={imageFailure}
            onRequests={() => setSurface("requests")}
            canSeeQueue={isStaff}
            onView={() => setSurface("desk")}
            onDone={restart}
          />
        ) : session ? (
          <div className="workspace">
            <section className="column">
              {stage === "diagnose" ? (
                <Diagnose session={session} onChoose={choose} onUndo={undo} busy={busy} />
              ) : stage === "fix" ? (
                <Fix
                  session={session} activeIndex={failedSoFar} onMark={mark}
                  onSkip={() => setStage("escalate")} busy={busy}
                  check={check} onCheck={setCheck}
                />
              ) : (
                <Escalate
                  session={session} note={note} setNote={setNote} catalog={catalog} images={images} onSaveDetails={saveDetails} onUndo={undo}
                  onSend={send} onBack={() => setStage("fix")} busy={busy}
                  check={check} includeCheck={includeCheck} setIncludeCheck={setIncludeCheck}
                />
              )}
            </section>

            <aside className="sidebar">
              <div className="cardlet">
                <div className="summary-row"><p className="label">Your report</p>
                  <button className="btn btn-plain btn-sm" onClick={() => void restart()} disabled={busy}>Start over</button></div>
                {stage !== "escalate" ? <p className="said">{session.description || "No additional description provided."}</p> : null}
                <p className="meta">
                  {[session.device, session.operatingSystem, session.categoryLabel]
                    .filter(Boolean).join(", ")}
                </p>
              </div>

              {stage !== "escalate" ? <div className="cardlet">
                <p className="label">What we know so far</p>
                {session.facts.length ? (
                  <dl className="facts">
                    {session.facts.map((f, i) => (
                      <div className="fact" key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>
                    ))}
                  </dl>
                ) : (
                  <p className="hint">
                    This fills in as you answer. It's exactly what your IT team will see.
                  </p>
                )}
              </div> : null}
              {stage !== "diagnose" ? <div className="cardlet">
                <p className="label">Your route</p>
                <Trail nodes={session.path} />
              </div> : null}
            </aside>
          </div>
        ) : null}
      </main>

      {!usingLiveBackend && profile ? (
        <footer className="demo-flag">
          Demo. The people and tickets are examples, and changes reset when you reload.
        </footer>
      ) : null}

      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </div>
  );
}
