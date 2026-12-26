import type { TicketAttachment } from "@/types";
const demoImages = new Map<string, { attachment: TicketAttachment; ticketId: string; blob: Blob }>();
/**
 * In-memory adapter.
 *
 * Implements the same `Api` contract as the Supabase client, including
 * traversal rules and role checks, so the app is fully explorable with no
 * database. State lives in module memory and resets on reload — that is
 * the honest limitation, and exactly the one the real backend removes.
 */

import type {
  Api, AssignableStaff, AttemptOutcome, Catalog, Diagnosis, DiagnosisSummary, EditableNode,
  EditableOption, EditableTree, Fact, Priority, Profile, Question, QueueStats,
  PeopleApi, Person, SavedRoute, SessionState, Step, TicketDetail, TicketRow, TicketStatus, TrailNode, TicketMessage, RequesterTicket, AdminAuditEvent, WhatWorks,
} from "@/types";
import { validateMockTree } from "./treeValidation";
import { CATEGORIES, DEVICES, SYSTEMS } from "@/data/categories";
import { DIAGNOSES } from "@/data/diagnoses";
import { TREES } from "@/data/trees";

/* ------------------------------- storage -------------------------------- */

interface MNode { id: string; treeId: string; key: string; question: string; factLabel: string; shortLabel: string; position: number; optionIds: string[] }
interface MOption { id: string; nodeId: string; label: string; factValue: string; position: number; nextNodeId: string | null; diagnosisId: string | null }
interface MTree { id: string; categoryId: string; version: number; status: "draft" | "published" | "archived"; rootLabel: string; rootNodeId: string | null }
interface MDiagnosis { id: string; key: string; title: string; shortLabel: string; nodeLabel: string; priority: Priority; stepIds: string[] }
interface MSession { id: string; userId: string; categoryId: string; treeId: string; description: string; device: string | null; operatingSystem: string | null; currentNodeId: string | null; diagnosisId: string | null; status: SessionState["status"]; answers: { nodeId: string; optionId: string }[]; attempts: { stepId: string; outcome: AttemptOutcome }[] }
interface MTicket { id: string; sessionId: string; reference: string; requesterId: string; requester: string; assignee: string | null; assigneeId: string | null; categoryId: string; categoryLabel: string; categoryShort: string; diagnosisId: string | null; diagnosisLabel: string | null; subject: string; userNote: string; priority: Priority; status: TicketStatus; createdAt: string; resolvedAt?: string; resolution?: string; messages: TicketMessage[]; notes: { author: string; body: string; createdAt: string }[] }

let seq = 1;
const uid = (p: string) => `${p}_${seq++}`;

const categories: Record<string, { id: string; slug: string; label: string; shortLabel: string; hint: string; icon: string; position: number; treeIds: string[] }> = {};
const trees: Record<string, MTree> = {};
const nodes: Record<string, MNode> = {};
const options: Record<string, MOption> = {};
const diagnoses: Record<string, MDiagnosis> = {};
const steps: Record<string, Step> = {};
const sessions: Record<string, MSession> = {};
const tickets: MTicket[] = [];
let routes: SavedRoute[] = [];
let refCounter = 2481;

/* --------------------------- who is signed in --------------------------- */

const PEOPLE: Record<string, Profile> = {
  "maya@northgate.test":  { id: "u_maya",   fullName: "Maya Okafor",  email: "maya@northgate.test",   role: "end_user" },
  "jordan@northgate.test": { id: "u_jordan", fullName: "Jordan Ellis", email: "jordan@northgate.test", role: "technician" },
  "sam@northgate.test":   { id: "u_sam",    fullName: "Sam Adeyemi",  email: "sam@northgate.test",    role: "admin" },
};

let current: Profile | null = null;

const team: Person[] = [
  ...Object.values(PEOPLE).map((p): Person => ({ id: p.id, fullName: p.fullName, email: p.email, role: p.role as Person["role"], status: "active", lastSeen: null })),
  { id: "u_priya", fullName: "Priya Raman", email: "priya@northgate.test", role: "end_user", status: "active", lastSeen: null },
  { id: "u_lena", fullName: "Lena Fischer", email: "lena@northgate.test", role: "technician", status: "invited", lastSeen: null },
];
const demoLink = () => `https://help.northgate.test/#/welcome/${Math.random().toString(36).slice(2)}`;
const people: PeopleApi = {
  async getPeople() { return wait(team.map(p => ({ ...p }))); },
  async updatePerson(id, { role, disabled }) {
    const person = team.find(p => p.id === id);
    if (!person) fail("That person isn’t here.");
    if (role) person!.role = role;
    if (disabled !== undefined) person!.status = disabled ? "disabled" : "active";
    return wait(undefined);
  },
  async invitePerson({ fullName, email, role }) {
    if (team.some(p => p.email === email.trim().toLowerCase())) fail("Someone already uses that email.");
    team.push({ id: uid("u"), fullName: fullName.trim(), email: email.trim().toLowerCase(), role, status: "invited", lastSeen: null });
    return wait(demoLink());
  },
  async newLink() { return wait(demoLink()); },
  async changePassword() { return wait(undefined); },
};

/* ------------------------------- seeding -------------------------------- */

for (const [key, d] of Object.entries(DIAGNOSES)) {
  const id = uid("dx");
  diagnoses[id] = { id, key, title: d.title, shortLabel: d.short, nodeLabel: d.node, priority: d.priority, stepIds: [] };
  d.steps.forEach(([title, detail], i) => {
    const sid = uid("st");
    steps[sid] = { id: sid, position: i + 1, title, detail };
    diagnoses[id]!.stepIds.push(sid);
  });
}
const dxByKey = (key: string) => Object.values(diagnoses).find((d) => d.key === key)!;

CATEGORIES.forEach((c, i) => {
  const catId = uid("cat");
  categories[catId] = { id: catId, ...c, position: i, treeIds: [] };
  const spec = TREES[c.slug]!;
  const treeId = uid("tree");
  const byKey: Record<string, string> = {};

  Object.entries(spec.nodes).forEach(([key, n], pos) => {
    const nid = uid("node");
    nodes[nid] = { id: nid, treeId, key, question: n[0], factLabel: n[1], shortLabel: n[2], position: pos, optionIds: [] };
    byKey[key] = nid;
  });

  Object.entries(spec.nodes).forEach(([key, n]) => {
    n[3].forEach(([label, factValue, target], pos) => {
      const oid = uid("opt");
      options[oid] = {
        id: oid, nodeId: byKey[key]!, label, factValue, position: pos,
        nextNodeId: target.startsWith("node:") ? byKey[target.slice(5)]! : null,
        diagnosisId: target.startsWith("dx:") ? dxByKey(target.slice(3)).id : null,
      };
      nodes[byKey[key]!]!.optionIds.push(oid);
    });
  });

  trees[treeId] = { id: treeId, categoryId: catId, version: 1, status: "published", rootLabel: spec.rootLabel, rootNodeId: byKey[spec.root]! };
  categories[catId]!.treeIds.push(treeId);
});

const publishedTree = (categoryId: string) =>
  Object.values(trees).find((t) => t.categoryId === categoryId && t.status === "published");

/* ------------------------------ projections ----------------------------- */

const wireQuestion = (id: string): Question => {
  const n = nodes[id]!;
  return {
    id: n.id, key: n.key, question: n.question, factLabel: n.factLabel, shortLabel: n.shortLabel,
    options: n.optionIds.map((o) => ({ id: o, label: options[o]!.label })),
  };
};

const wireDiagnosis = (id: string): Diagnosis => {
  const d = diagnoses[id]!;
  return { ...d, steps: d.stepIds.map((s) => steps[s]!) };
};

function state(sessionId: string): SessionState {
  const s = sessions[sessionId]!;
  const tree = trees[s.treeId]!;
  const facts: Fact[] = s.answers.map((a) => ({
    label: nodes[a.nodeId]!.factLabel, value: options[a.optionId]!.factValue,
  }));

  const path: TrailNode[] = [{ label: tree.rootLabel, answer: null, state: "known" }];
  s.answers.forEach((a) =>
    path.push({ label: nodes[a.nodeId]!.shortLabel, answer: options[a.optionId]!.label, state: "known" }));
  if (s.currentNodeId) path.push({ label: nodes[s.currentNodeId]!.shortLabel, answer: null, state: "current" });
  path.push(s.diagnosisId
    ? { label: diagnoses[s.diagnosisId]!.nodeLabel, answer: null, state: "known", terminal: true }
    : { label: "Diagnosis", answer: null, state: "unknown", terminal: true });

  return {
    id: s.id, description: s.description, device: s.device, operatingSystem: s.operatingSystem,
    categoryLabel: categories[s.categoryId]!.label, status: s.status, facts, path,
    attempts: s.attempts.map((a) => ({ stepId: a.stepId, title: steps[a.stepId]!.title, outcome: a.outcome })),
    node: s.currentNodeId ? wireQuestion(s.currentNodeId) : null,
    diagnosis: s.diagnosisId ? wireDiagnosis(s.diagnosisId) : null,
  };
}

const editableTree = (treeId: string): EditableTree => {
  const t = trees[treeId]!;
  return {
    id: t.id, categoryId: t.categoryId, version: t.version, status: t.status,
    rootLabel: t.rootLabel, rootNodeId: t.rootNodeId,
    nodes: Object.values(nodes)
      .filter((n) => n.treeId === treeId)
      .sort((a, b) => a.position - b.position)
      .map<EditableNode>((n) => ({
        id: n.id, key: n.key, question: n.question, factLabel: n.factLabel,
        shortLabel: n.shortLabel, position: n.position,
        options: n.optionIds.map<EditableOption>((o) => ({ ...options[o]! })),
      })),
  };
};

/* -------------------------------- helpers ------------------------------- */

const wait = <T,>(v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), 110));
function cleanText(value: string, limit: number) {
  const clean = value.replace(/\r\n/g, "\n").trim();
  if ([...clean].length > limit) throw new Error(`Text is limited to ${limit.toLocaleString()} characters`);
  return clean;
}
const fail = (msg: string): never => { throw new Error(msg); };
const me = () => current ?? fail("Sign in to continue");
const staff = () => { const p = me(); if (!["technician", "admin"].includes(p.role)) fail("The IT desk is for technicians"); return p; };
const admin = () => { const p = me(); if (p.role !== "admin") fail("Only admins can edit trees"); return p; };
const mine = (s: MSession) => { if (s.userId !== me().id) fail("Not your session"); return s; };
const draftTree = (treeId: string) => {
  const tree = trees[treeId] ?? fail("Tree not found");
  if (tree.status !== "draft") fail("Only draft questions can be edited");
  return tree;
};
const nodeInDraft = (treeId: string, nodeId: string) => {
  draftTree(treeId);
  const node = nodes[nodeId] ?? fail("Question not found");
  if (node.treeId !== treeId) fail("That question does not belong to this draft");
  return node;
};

/* --------------------------- demo queue content -------------------------- */

function replay(args: {
  who: Profile; slug: string; device: string; os: string; description: string;
  answers: string[]; attempted: number; note: string; status?: TicketStatus;
  assignee?: string; minutes: number; fix?: string; took?: number;
}) {
  const cat = Object.values(categories).find((c) => c.slug === args.slug)!;
  const tree = publishedTree(cat.id)!;
  const s: MSession = {
    id: uid("ses"), userId: args.who.id, categoryId: cat.id, treeId: tree.id,
    description: args.description, device: args.device, operatingSystem: args.os,
    currentNodeId: tree.rootNodeId, diagnosisId: null, status: "in_progress", answers: [], attempts: [],
  };
  sessions[s.id] = s;

  for (const label of args.answers) {
    if (!s.currentNodeId) break;
    const oid = nodes[s.currentNodeId]!.optionIds.find((o) => options[o]!.label === label)!;
    s.answers.push({ nodeId: s.currentNodeId, optionId: oid });
    s.currentNodeId = options[oid]!.nextNodeId;
    s.diagnosisId = options[oid]!.diagnosisId;
  }

  const d = diagnoses[s.diagnosisId!]!;
  d.stepIds.slice(0, args.attempted).forEach((stepId) => s.attempts.push({ stepId, outcome: "failed" }));
  s.status = "escalated";

  tickets.push({
    id: uid("tkt"), sessionId: s.id, reference: `RSV-${refCounter++}`,
    requesterId: args.who.id, requester: args.who.fullName, assignee: args.assignee ?? null, assigneeId: Object.values(PEOPLE).find(p => p.fullName === args.assignee)?.id ?? null,
    categoryId: cat.id, categoryLabel: cat.label, categoryShort: cat.shortLabel,
    diagnosisId: d.id, diagnosisLabel: d.shortLabel, subject: d.title.replace(/\.$/, ""),
    userNote: args.note, priority: d.priority, status: args.status ?? "new",
    createdAt: new Date(Date.now() - args.minutes * 60000).toISOString(), notes: [], messages: [],
    ...(args.fix ? { resolution: args.fix, resolvedAt: new Date(Date.now() - (args.minutes - args.took!) * 60000).toISOString() } : {}),
  });
}

replay({ who: PEOPLE["maya@northgate.test"]!, slug: "wifi", device: "Laptop", os: "macOS", minutes: 6,
  description: "My laptop connects to Wi-Fi but websites won't load.",
  answers: ["Yes", "Yes", "All of them", "Nothing changed"], attempted: 3,
  note: "Happens on the third floor only. Worked fine yesterday." });

replay({ who: { id: "u_samir", fullName: "Samir Haddad", email: "samir@northgate.test", role: "end_user" },
  slug: "wifi", device: "Laptop", os: "Windows", minutes: 31,
  description: "Connected to the office network but every page times out.",
  answers: ["Yes", "Yes", "All of them", "Nothing changed"], attempted: 1,
  note: "I'm in the third floor meeting room." });

replay({ who: { id: "u_lena", fullName: "Lena Fischer", email: "lena@northgate.test", role: "end_user" },
  slug: "wifi", device: "Laptop", os: "macOS", minutes: 44,
  description: "Wi-Fi says connected but nothing opens.",
  answers: ["Yes", "Not sure", "All of them", "Not sure"], attempted: 2,
  note: "Third floor, near the printers." });

replay({ who: { id: "u_daniel", fullName: "Daniel Reyes", email: "daniel@northgate.test", role: "end_user" },
  slug: "login", device: "Phone", os: "iOS", minutes: 24,
  description: "It keeps saying my code is wrong even though I just generated it.",
  answers: ["The verification code won't work"], attempted: 2,
  note: "I replaced my phone on Monday.", status: "assigned", assignee: "Jordan Ellis" });

replay({ who: { id: "u_alex", fullName: "Alex Whitfield", email: "alex@northgate.test", role: "end_user" },
  slug: "software", device: "Laptop", os: "Windows", minutes: 63,
  description: "The design app gets to about 60% and then quits.",
  answers: ["While installing", "No"], attempted: 2,
  note: "The error mentions a temp folder.", status: "waiting" });

replay({ who: { id: "u_priya", fullName: "Priya Raman", email: "priya@northgate.test", role: "end_user" },
  slug: "printing", device: "Laptop", os: "macOS", minutes: 142,
  description: "Nothing comes out and the queue just keeps growing.",
  answers: ["Yes", "Yes, they pile up"], attempted: 2,
  note: "Third time this month.", status: "needs_review" });

replay({ who: { id: "u_tom", fullName: "Tom Bergström", email: "tom@northgate.test", role: "end_user" },
  slug: "hardware", device: "Desktop", os: "Windows", minutes: 190,
  description: "My keyboard stopped being recognised after the weekend.",
  answers: ["Yes", "An accessory isn't detected"], attempted: 2,
  note: "It works fine on my colleague's machine.", status: "needs_review" });

const DAY = 24 * 60;
replay({ who: { id: "u_omar", fullName: "Omar Nasser", email: "omar@northgate.test", role: "end_user" },
  slug: "wifi", device: "Laptop", os: "Windows", minutes: 12 * DAY, took: 95,
  description: "Connected, but no website opens.",
  answers: ["Yes", "Yes", "All of them", "Nothing changed"], attempted: 3, note: "Third floor.",
  status: "resolved", assignee: "Jordan Ellis",
  fix: "The third-floor access point had stopped handing out addresses. Restarted it, and laptops reconnected within a minute." });

replay({ who: { id: "u_grace", fullName: "Grace Lindqvist", email: "grace@northgate.test", role: "end_user" },
  slug: "login", device: "Phone", os: "Android", minutes: 19 * DAY, took: 40,
  description: "My sign-in code is always wrong.",
  answers: ["The verification code won't work"], attempted: 2, note: "New phone.",
  status: "resolved", assignee: "Sam Adeyemi",
  fix: "Removed the old phone from the account and set up the code again on the new one." });

/** Made-up history for the demo: how many people each step helped, then how many went to IT. */
const HISTORY: Record<string, [number[], number]> = {
  dns: [[9, 6, 1], 5], mfa: [[7, 3], 6], stuck: [[8, 4], 3], install: [[3, 5], 4], locked: [[2, 1], 9],
};

const rowOf = (t: MTicket): TicketRow => ({
  id: t.id, reference: t.reference, requester: t.requester, assignee: t.assignee, assigneeId: t.assigneeId,
  categoryLabel: t.categoryLabel, categoryShort: t.categoryShort,
  diagnosisLabel: t.diagnosisLabel, subject: t.subject,
  priority: t.priority, status: t.status, createdAt: t.createdAt,
  activityAt: t.messages.reduce((latest, message) => message.createdAt > latest ? message.createdAt : latest, t.resolvedAt ?? t.createdAt),
});

const demoStarted = new Date().toISOString();
const routeFingerprints = new Map<string, SavedRoute>();
const auditEvents: (AdminAuditEvent & { categoryId: string })[] = [];
function audit(treeId: string, action: string, target: string) {
  auditEvents.unshift({ id: uid("audit"), categoryId: trees[treeId]!.categoryId, actor: me().fullName, action, target, createdAt: new Date().toISOString() });
}
const requesterRow = (t: MTicket): RequesterTicket => ({ id: t.id, reference: t.reference, subject: t.subject,
  status: t.status, categoryLabel: t.categoryLabel, createdAt: t.createdAt,
  lastActivityAt: t.messages.reduce((latest, m) => m.createdAt > latest ? m.createdAt : latest, t.resolvedAt ?? t.createdAt) });

function routeSnapshot(t: MTicket) {
  const session = sessions[t.sessionId]!;
  return {
    category: t.categoryLabel,
    diagnosis: diagnoses[t.diagnosisId!]?.title ?? "Needs triage",
    path: session.answers.map(a => ({ question: nodes[a.nodeId]!.question, answer: options[a.optionId]!.label })),
    attempts: state(session.id).attempts,
  };
}

/* ------------------------------- the adapter ---------------------------- */

export const mockApi: Api = {
  people,

  async getProfile() { return wait(current); },

  async signIn(email) {
    const found = PEOPLE[email.trim().toLowerCase()];
    if (!found) fail("No account with that address. Try maya@, jordan@ or sam@northgate.test");
    current = found!;
    return wait(current);
  },

  async signOut() { current = null; return wait(undefined); },

  async getCatalog(): Promise<Catalog> {
    return wait({
      categories: Object.values(categories)
        .filter((c) => publishedTree(c.id))
        .sort((a, b) => a.position - b.position)
        .map(({ id, slug, label, shortLabel, hint, icon }) => ({ id, slug, label, shortLabel, hint, icon })),
      devices: DEVICES,
      systems: SYSTEMS,
    });
  },

  async startSession({ categoryId, description, device, operatingSystem }) {
    const user = me();
    const tree = publishedTree(categoryId) ?? fail("That category has no published questions yet");
    const id = uid("ses");
    sessions[id] = {
      id, userId: user.id, categoryId, treeId: tree.id, description: cleanText(description, 4000),
      device: cleanText(device, 200), operatingSystem: cleanText(operatingSystem, 200), currentNodeId: tree.rootNodeId, diagnosisId: null,
      status: "in_progress", answers: [], attempts: [],
    };
    return wait(state(id));
  },

  async updateSessionDetails(sessionId, details) {
    const s = mine(sessions[sessionId] ?? fail("Session not found"));
    if (s.status !== "in_progress") fail("This session is no longer active");
    const values = { description: cleanText(details.description, 4000), device: cleanText(details.device, 200), operatingSystem: cleanText(details.operatingSystem, 200) };
    Object.assign(s, values);
    return wait(state(s.id));
  },

  async getSession(sessionId) {
    const s = mine(sessions[sessionId] ?? fail("Session not found"));
    return wait(state(s.id));
  },

  async abandonSession(sessionId) {
    const s = mine(sessions[sessionId] ?? fail("Session not found"));
    if (s.status === "in_progress") s.status = "abandoned";
    return wait(undefined);
  },

  async answer(sessionId, optionId) {
    const s = mine(sessions[sessionId] ?? fail("Session not found"));
    if (s.status !== "in_progress") fail("This session is no longer active");
    const currentNodeId = s.currentNodeId;
    if (currentNodeId === null) throw new Error("This diagnosis has already concluded");
    const o = options[optionId];
    if (!o || o.nodeId !== currentNodeId) {
      throw new Error("That answer does not belong to the current question");
    }
    s.answers.push({ nodeId: currentNodeId, optionId });
    s.currentNodeId = o.nextNodeId;
    s.diagnosisId = o.diagnosisId;
    return wait(state(sessionId));
  },

  async undoLastAnswer(sessionId) {
    const s = mine(sessions[sessionId] ?? fail("Session not found"));
    if (s.status !== "in_progress") fail("This session is no longer active");
    const last = s.answers.pop() ?? fail("There is nothing to undo");
    s.attempts = [];
    s.currentNodeId = last.nodeId;
    s.diagnosisId = null;
    return wait(state(sessionId));
  },

  async recordAttempt(sessionId, stepId, outcome) {
    const s = mine(sessions[sessionId] ?? fail("Session not found"));
    if (s.status !== "in_progress") fail("This session is no longer active");
    const diagnosisId = s.diagnosisId;
    if (diagnosisId === null) throw new Error("Reach a diagnosis before recording troubleshooting steps");

    const diagnosis = diagnoses[diagnosisId] ?? fail("Diagnosis not found");
    if (!diagnosis.stepIds.includes(stepId)) fail("That step is not part of this diagnosis");

    const existing = s.attempts.find((a) => a.stepId === stepId);
    if (existing) {
      if (existing.outcome === outcome) return wait(state(sessionId));
      fail("That troubleshooting result is already recorded");
    }

    const expected = diagnosis.stepIds.find((id) => !s.attempts.some((a) => a.stepId === id));
    if (!expected) fail("All troubleshooting steps have already been recorded");
    if (expected !== stepId) fail("Troubleshooting steps must be recorded in order");

    s.attempts.push({ stepId, outcome });
    if (outcome === "fixed") s.status = "resolved";
    return wait(state(sessionId));
  },

  async escalate(sessionId, note) {
    const s = mine(sessions[sessionId] ?? fail("Session not found"));
    const existing = tickets.find((t) => t.sessionId === sessionId);
    if (s.status === "escalated" && existing) return wait({ id: existing.id, reference: existing.reference });
    note = cleanText(note, 2000);
    if (s.status !== "in_progress") fail("This session is no longer active");
    const diagnosisId = s.diagnosisId;
    if (diagnosisId === null) throw new Error("Complete the diagnostic questions before escalating");
    if (tickets.some((t) => t.sessionId === sessionId)) fail("This has already been sent to IT");
    const d = diagnoses[diagnosisId] ?? fail("Diagnosis not found");
    const cat = categories[s.categoryId]!;
    const t: MTicket = {
      id: uid("tkt"), sessionId, reference: `RSV-${refCounter++}`,
      requesterId: s.userId, requester: me().fullName, assignee: null, assigneeId: null,
      categoryId: cat.id, categoryLabel: cat.label, categoryShort: cat.shortLabel,
      diagnosisId: d.id, diagnosisLabel: d.shortLabel, subject: d.title.replace(/\.$/, ""),
      userNote: note, priority: d.priority, status: "new",
      createdAt: new Date().toISOString(), notes: [], messages: [],
    };
    tickets.unshift(t);
    s.status = "escalated";
    return wait({ id: t.id, reference: t.reference });
  },

  async getMyTickets() {
    const user = me(); return wait(tickets.filter(t => t.requesterId === user.id).map(requesterRow));
  },
  async getMyTicket(id) {
    const t = tickets.find(t => t.id === id && t.requesterId === me().id) ?? fail("Request not found");
    return wait({ ...requesterRow(t), resolution: t.resolution ?? null, description: sessions[t.sessionId]?.description ?? "", messages: t.messages.map(m => ({ ...m })) });
  },
  async sendTicketMessage(ticketId, body, waitForReply = false, images = []) {
    const user = me();
    const t = tickets.find(t => t.id === ticketId) ?? fail("Request not found");
    const owner = t.requesterId === user.id;
    if (!owner) staff();
    if (t.status === "resolved") fail("Resolved requests cannot receive replies");
    const clean = cleanText(body, 4000);
    if (!clean) fail("Write a message before sending it");
    if (owner && waitForReply) fail("Only IT can request a reply");
    if (images.length > 3) fail("Attach at most three images");
    const messageId = uid("msg");
    for (const image of images) {
      const id = uid("image");
      demoImages.set(id, { ticketId, blob: image.file, attachment: { id, messageId, filename: image.file.name, size: image.file.size, width: image.width, height: image.height } });
    }
    t.messages.push({ id: messageId, author: user.fullName, senderKind: owner ? "requester" : "staff", body: clean, createdAt: new Date().toISOString() });
    if (owner) t.status = "needs_review";
    else if (waitForReply) {
      t.status = "waiting";
      if (!t.assigneeId) { t.assigneeId = user.id; t.assignee = user.fullName; }
    } else {
      t.status = "assigned";
      if (!t.assigneeId) { t.assigneeId = user.id; t.assignee = user.fullName; }
    }
    return wait(undefined);
  },

  async getTicketAttachments(ticketId) {
    const user = me(); const ticket = tickets.find(t => t.id === ticketId) ?? fail("Request not found");
    if (ticket.requesterId !== user.id) staff();
    return [...demoImages.values()].filter(i => i.ticketId === ticketId).map(i => i.attachment);
  },
  async getAttachmentImage(attachment) {
    const image = demoImages.get(attachment.id) ?? fail("Image unavailable");
    await mockApi.getTicketAttachments(image.ticketId);
    return image.blob;
  },

  async getTickets() { staff(); return wait(tickets.map(rowOf)); },

  async getTicket(id): Promise<TicketDetail> {
    staff();
    const t = tickets.find((x) => x.id === id) ?? fail("Ticket not found");
    const s = state(t!.sessionId);
    return wait({
      ...rowOf(t!),
      description: s.description, device: s.device, operatingSystem: s.operatingSystem,
      userNote: t!.userNote, facts: s.facts, attempts: s.attempts,
      path: s.path.map((n) => ({ ...n, state: "known" as const })),
      notes: t!.notes, messages: [...t.messages], pathSaved: await mockApi.isRouteSaved(t.id),
      resolution: t.resolution ?? null,
      pastFixes: tickets.filter((o) => o !== t && o.diagnosisId === t.diagnosisId && o.status === "resolved" && o.resolution)
        .sort((a, b) => b.resolvedAt!.localeCompare(a.resolvedAt!)).slice(0, 3)
        .map((o) => ({ reference: o.reference, fix: o.resolution!, resolvedAt: o.resolvedAt! })),
    });
  },

  async getAssignableStaff(): Promise<AssignableStaff[]> {
    staff();
    return wait(Object.values(PEOPLE).filter(person => person.role === "technician" || person.role === "admin").map(({ id, fullName }) => ({ id, fullName })));
  },

  async assignTicket(id, assigneeId) {
    staff();
    const ticket = tickets.find(item => item.id === id) ?? fail("Ticket not found");
    if (ticket.status === "resolved") fail("Resolved tickets cannot be reassigned");
    if (assigneeId !== null) {
      const assignee = Object.values(PEOPLE).find(person => person.id === assigneeId && (person.role === "technician" || person.role === "admin"));
      if (!assignee) fail("That staff member is not available");
      ticket.assigneeId = assignee!.id; ticket.assignee = assignee!.fullName;
    } else {
      ticket.assigneeId = null; ticket.assignee = null;
    }
    return wait(undefined);
  },

  async isRouteSaved(ticketId) {
    staff();
    const ticket = tickets.find(item => item.id === ticketId) ?? fail("Ticket not found");
    return wait(Boolean(routeFingerprints.get(JSON.stringify(routeSnapshot(ticket)))));
  },

  async updateTicket(id, patch) {
    const who = staff();
    const t = tickets.find((x) => x.id === id) ?? fail("Ticket not found");
    if (patch.status && patch.status !== t.status &&
      (t.status === "resolved" || !["assigned", "waiting", "resolved"].includes(patch.status))) {
      fail("That status change is not available");
    }
    if (patch.status && patch.status !== t.status && ["waiting", "needs_review"].includes(patch.status)) fail("Use the conversation to request a reply");
    if (patch.assignToMe && (t.status === "resolved" || (t.assignee && t.assignee !== who.fullName))) {
      fail("This ticket cannot be assigned to you");
    }
    if (patch.status === "assigned" && !patch.assignToMe && !t.assignee) fail("Assign the ticket first");
    if (patch.status === "resolved" && t.status !== "resolved") t.resolvedAt = new Date().toISOString();
    if (patch.status) t!.status = patch.status;
    if (patch.priority) t!.priority = patch.priority;
    if (patch.assignToMe) { t!.assignee = who.fullName; t!.assigneeId = who.id; }
    return wait(undefined);
  },

  async resolveTicket(id, fix) {
    staff();
    const clean = cleanText(fix, 1000);
    const t = tickets.find((x) => x.id === id) ?? fail("Ticket not found");
    if (t.status !== "resolved") await mockApi.updateTicket(id, { status: "resolved" });
    if (clean) t.resolution = clean;
  },

  async addNote(ticketId, body) {
    const who = staff();
    const cleanBody = body.trim();
    if (!cleanBody) fail("Write a note before adding it");
    if (cleanBody.length > 2000) fail("Internal notes are limited to 2,000 characters");
    const t = tickets.find((x) => x.id === ticketId) ?? fail("Ticket not found");
    t!.notes.push({ author: who.fullName, body: cleanBody, createdAt: new Date().toISOString() });
    return wait(undefined);
  },

  async getStats(): Promise<QueueStats> {
    staff();
    return wait({
      open: tickets.filter((t) => t.status !== "resolved").length,
      needsReview: tickets.filter((t) => t.status === "needs_review").length,
      resolvedToday: 22 + tickets.filter((t) => t.status === "resolved" && t.resolvedAt! >= demoStarted).length,
      avgResolutionMinutes: 18,
    });
  },

  async getWhatWorks(): Promise<WhatWorks> {
    staff();
    const rows = Object.values(diagnoses).map((d) => {
      const [helped, sent] = HISTORY[d.key] ?? [[], 0];
      const live = Object.values(sessions).filter((s) => s.diagnosisId === d.id);
      const solvedBefore = helped.reduce((a, b) => a + b, 0);
      // Steps are tried in order, so whoever an earlier step didn't help went on to the next.
      const perStep = d.stepIds.map((id, i) => {
        const outcomes = live.filter((s) => s.status === "resolved" || s.status === "escalated").flatMap((s) => s.attempts).filter((a) => a.stepId === id);
        const before = helped.length ? sent + helped.slice(i).reduce((a, b) => a + b, 0) : 0;
        return { title: steps[id]!.title, tried: before + outcomes.filter((a) => a.outcome !== "skipped").length, fixed: (helped[i] ?? 0) + outcomes.filter((a) => a.outcome === "fixed").length };
      });
      return { id: d.id, label: d.shortLabel, solved: solvedBefore + live.filter((s) => s.status === "resolved").length, sent: sent + live.filter((s) => s.status === "escalated").length, steps: perStep };
    }).filter((d) => d.solved + d.sent).sort((a, b) => b.sent - a.sent || b.solved - a.solved || a.label.localeCompare(b.label));
    const total = (key: "solved" | "sent") => rows.reduce((sum, d) => sum + d[key], 0);
    return wait({ days: 90, solved: total("solved"), sent: total("sent"), unknown: 11 + Object.values(sessions).filter((s) => s.status === "abandoned" && s.diagnosisId).length, diagnoses: rows });
  },

  async getRoutes() { staff(); return wait(routes); },

  async saveRoute(ticketId) {
    const user = staff();
    const t = tickets.find(t => t.id === ticketId) ?? fail("Ticket not found");
    const snapshot = routeSnapshot(t);
    const fingerprint = JSON.stringify(snapshot);
    const existing = routeFingerprints.get(fingerprint);
    if (existing) return wait(existing);
    const route: SavedRoute = { id: uid("route"), name: `${t.categoryShort} → ${t.diagnosisLabel ?? "Needs triage"}`,
      ...snapshot, savedBy: user.fullName, savedAt: new Date().toISOString() };
    routes.unshift(route); routeFingerprints.set(fingerprint, route);
    return wait(route);
  },

  /* ----------------------------- authoring ---------------------------- */

  async getTree(treeId) { admin(); if (!trees[treeId]) fail("Tree not found"); return wait(editableTree(treeId)); },
  async validateTree(treeId) { admin(); return wait(validateMockTree(editableTree(treeId), new Set(Object.keys(diagnoses)))); },
  async getTreeVersions(categoryId) {
    admin(); return wait(Object.values(trees).filter(t => t.categoryId === categoryId).sort((a,b) => b.version - a.version)
      .map(t => ({ id: t.id, version: t.version, status: t.status, createdAt: demoStarted, publishedAt: t.status === "draft" ? null : demoStarted })));
  },
  async getAdminAudit(categoryId) { admin(); return wait(auditEvents.filter(e => e.categoryId === categoryId).slice(0,50)); },
  async openDraft(categoryId) {
    admin();
    const existing = Object.values(trees).find((t) => t.categoryId === categoryId && t.status === "draft");
    if (existing) return wait(editableTree(existing.id));

    const source = publishedTree(categoryId) ?? fail("Nothing to clone");
    const draftId = uid("tree");
    const version = Math.max(...Object.values(trees).filter((t) => t.categoryId === categoryId).map((t) => t.version)) + 1;
    trees[draftId] = { id: draftId, categoryId, version, status: "draft", rootLabel: source!.rootLabel, rootNodeId: null };

    const map: Record<string, string> = {};
    Object.values(nodes).filter((n) => n.treeId === source!.id).forEach((n) => {
      const nid = uid("node");
      nodes[nid] = { ...n, id: nid, treeId: draftId, optionIds: [] };
      map[n.id] = nid;
    });
    Object.values(options).filter((o) => map[o.nodeId]).forEach((o) => {
      const oid = uid("opt");
      options[oid] = { ...o, id: oid, nodeId: map[o.nodeId]!, nextNodeId: o.nextNodeId ? map[o.nextNodeId]! : null };
      nodes[map[o.nodeId]!]!.optionIds.push(oid);
    });
    trees[draftId]!.rootNodeId = source!.rootNodeId ? map[source!.rootNodeId]! : null;

    audit(draftId, "draft_created", `Version ${version}`);
    return wait(editableTree(draftId));
  },

  async getDiagnosisOptions(): Promise<DiagnosisSummary[]> {
    admin();
    return wait(Object.values(diagnoses)
      .map(({ id, key, shortLabel, nodeLabel }) => ({ id, key, shortLabel, nodeLabel }))
      .sort((a, b) => a.shortLabel.localeCompare(b.shortLabel)));
  },

  async saveNode(treeId, node) {
    admin();
    draftTree(treeId);
    const question = cleanText(node.question ?? "", 2000);
    const factLabel = cleanText(node.factLabel ?? "", 200);
    const shortLabel = cleanText(node.shortLabel ?? "", 200);
    if (!question || !factLabel || !shortLabel) {
      fail("Question, fact label, and trail label are all required");
    }
    if (node.id) {
      const existingNode = nodeInDraft(treeId, node.id);
      Object.assign(existingNode, {
        question,
        factLabel,
        shortLabel,
      });
    } else {
      const id = uid("node");
      const position = Object.values(nodes).filter((n) => n.treeId === treeId).length;
      const key = shortLabel.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24) + "_" + position;
      nodes[id] = {
        id, treeId, key, position, optionIds: [],
        question,
        factLabel,
        shortLabel,
      };
      if (!trees[treeId]!.rootNodeId) trees[treeId]!.rootNodeId = id;
    }
    audit(treeId, node.id ? "question_edited" : "question_added", shortLabel);
    return wait(editableTree(treeId));
  },

  async deleteNode(treeId, nodeId) {
    admin();
    const currentNode = nodeInDraft(treeId, nodeId);
    const pointedAt = Object.values(options).filter((o) => o.nextNodeId === nodeId);
    if (pointedAt.length) fail("Another answer still leads here. Repoint it first.");
    if (trees[treeId]!.rootNodeId === nodeId) trees[treeId]!.rootNodeId = null;
    currentNode.optionIds.forEach((o) => delete options[o]);
    audit(treeId, "question_deleted", currentNode.shortLabel);
    delete nodes[nodeId];
    return wait(editableTree(treeId));
  },

  async saveOption(treeId, nodeId, option) {
    admin();
    const currentNode = nodeInDraft(treeId, nodeId);
    if (Boolean(option.nextNodeId) === Boolean(option.diagnosisId)) {
      fail("Every answer must lead to exactly one question or diagnosis");
    }
    const label = cleanText(option.label ?? "", 500);
    const factValue = cleanText(option.factValue ?? "", 1000);
    if (!label || !factValue) fail("Answer text and recorded value are required");
    if (option.nextNodeId) nodeInDraft(treeId, option.nextNodeId);
    if (option.diagnosisId && !diagnoses[option.diagnosisId]) fail("Diagnosis not found");
    if (option.id) {
      const existingOption = options[option.id] ?? fail("Answer not found");
      if (existingOption.nodeId !== currentNode.id) fail("That answer does not belong to this question");
      Object.assign(existingOption, {
        label,
        factValue,
        nextNodeId: option.nextNodeId ?? null,
        diagnosisId: option.diagnosisId ?? null,
      });
    } else {
      const id = uid("opt");
      options[id] = {
        id, nodeId, label, factValue,
        position: currentNode.optionIds.length,
        nextNodeId: option.nextNodeId ?? null, diagnosisId: option.diagnosisId ?? null,
      };
      currentNode.optionIds.push(id);
    }
    audit(treeId, "answer_changed", label);
    return wait(editableTree(treeId));
  },

  async deleteOption(treeId, nodeId, optionId) {
    admin();
    draftTree(treeId);
    const o = options[optionId] ?? fail("Answer not found");
    if (o.nodeId !== nodeId) fail("That answer does not belong to this question");
    const parent = nodeInDraft(treeId, nodeId);
    parent.optionIds = parent.optionIds.filter((x) => x !== optionId);
    audit(treeId, "answer_deleted", o.label);
    delete options[optionId];
    return wait(editableTree(treeId));
  },

  async setRootNode(treeId, nodeId) {
    admin();
    const tree = draftTree(treeId);
    nodeInDraft(treeId, nodeId);
    tree.rootNodeId = nodeId;
    audit(treeId, "root_changed", nodes[nodeId]!.shortLabel);
    return wait(editableTree(treeId));
  },

  async publishTree(treeId) {
    admin();
    const tree = trees[treeId] ?? fail("Tree not found");
    if (tree.status !== "draft") fail("Only a draft can be published");
    const validation = validateMockTree(editableTree(treeId), new Set(Object.keys(diagnoses)));
    if (!validation.valid) fail(validation.issues.map(i => i.message).join("; "));

    Object.values(trees)
      .filter((t) => t.categoryId === tree.categoryId && t.status === "published")
      .forEach((t) => { t.status = "archived"; });
    tree.status = "published";
    audit(treeId, "tree_published", `Version ${tree.version}`);

    return wait(editableTree(treeId));
  },
};
