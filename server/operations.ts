import type { Api, PeopleApi, SessionState, TicketAttachment, TicketDetail } from "../src/types";
import { Problem } from "./accounts";
import type { Tx } from "./database";

/**
 * What a signed-in person can ask for. Names and shapes come from the browser's
 * own `Api` type, so a change to one that misses the other does not compile.
 * Nothing here decides who may do what: `tx` runs as that person, and
 * PostgreSQL enforces it.
 */
type Local = "getProfile" | "signIn" | "signOut" | "sendTicketMessage" | "getAttachmentImage" | "people";
type Remote<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (tx: Tx, ...args: A) => R : never };
type Operations = Remote<Omit<Api, Local>> & Remote<Pick<PeopleApi, "getPeople" | "updatePerson">>;

/** Calls one of Resolve's SQL functions. The name is always written here, never taken from a request. */
async function rpc<T>(tx: Tx, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const entries = Object.entries(args);
  const list = entries.map(([key], i) => `${key} => $${i + 1}`).join(", ");
  const [row] = await tx.unsafe(`select public.${name}(${list}) as value`, entries.map(([, v]) => v as never));
  return row!.value as T;
}
const iso = (value: Date | null) => (value ? value.toISOString() : null);
const missing = (message: string): never => { throw new Problem(404, message); };
const tree = (tx: Tx, id: string) => rpc<never>(tx, "get_tree", { p_tree_id: id });
const ticketRow = (t: Record<string, any>) => ({
  id: t.id, reference: t.reference, requester: t.requester_name, assignee: t.assignee_name, assigneeId: t.assignee_id,
  categoryLabel: t.category_label, categoryShort: t.category_short, diagnosisLabel: t.diagnosis_label, subject: t.subject,
  priority: t.priority, status: t.status, createdAt: iso(t.created_at)!, activityAt: iso(t.activity_at ?? t.created_at)!,
});

export const operations: Operations = {
  async getCatalog(tx) {
    const rows = await tx`select c.id,c.slug,c.label,c.short_label,c.hint,c.icon from diagnostic_categories c
      where c.is_active and exists(select from diagnostic_trees t where t.category_id=c.id and t.status='published') order by c.position`;
    return {
      categories: rows.map((c) => ({ id: c.id, slug: c.slug, label: c.label, shortLabel: c.short_label, hint: c.hint, icon: c.icon })),
      devices: ["Laptop", "Desktop", "Phone", "Tablet", "Printer", "Other"],
      systems: ["macOS", "Windows", "iOS", "Android", "Linux", "Not sure"],
    };
  },
  startSession: (tx, i) => rpc(tx, "start_session", { p_category_id: i.categoryId, p_description: i.description, p_device: i.device, p_operating_system: i.operatingSystem }),
  updateSessionDetails: (tx, id, d) => rpc(tx, "update_session_details", { p_session_id: id, p_description: d.description, p_device: d.device, p_operating_system: d.operatingSystem }),
  getSession: (tx, id) => rpc(tx, "get_session_state", { p_session_id: id }),
  abandonSession: (tx, id) => rpc(tx, "abandon_session", { p_session_id: id }),
  answer: (tx, id, option) => rpc(tx, "answer_question", { p_session_id: id, p_option_id: option }),
  undoLastAnswer: (tx, id) => rpc(tx, "undo_last_answer", { p_session_id: id }),
  recordAttempt: (tx, id, step, outcome) => rpc(tx, "record_attempt", { p_session_id: id, p_step_id: step, p_outcome: outcome }),
  escalate: (tx, id, note) => rpc(tx, "escalate_session", { p_session_id: id, p_note: note }),

  getMyTickets: (tx) => rpc(tx, "get_my_tickets"),
  getMyTicket: (tx, id) => rpc(tx, "get_my_ticket", { p_ticket_id: id }),
  async getTicketAttachments(tx, ticket) {
    const rows = await tx`select id,message_id,filename,size_bytes,width,height from ticket_attachments where ticket_id=${ticket} order by created_at`;
    return rows.map((a): TicketAttachment => ({ id: a.id, messageId: a.message_id, filename: a.filename, size: a.size_bytes, width: a.width, height: a.height }));
  },

  async getTickets(tx) {
    // Open tickets come first, so a busy week can't push an old one off the list.
    return (await tx`select * from ticket_queue order by status='resolved', created_at desc limit 500`).map(ticketRow);
  },
  async getTicket(tx, id) {
    const [t] = await tx`select * from ticket_queue where id=${id}`;
    if (!t) return missing("That item is no longer available. Refresh and try again.");
    const session = await rpc<SessionState>(tx, "get_session_state", { p_session_id: t.session_id });
    const notes = await tx`select n.body,n.created_at,u.full_name from ticket_notes n left join users u on u.id=n.author_id where n.ticket_id=${id} order by n.created_at`;
    const messages = await tx`select id,sender_name,sender_kind,body,created_at from ticket_messages where ticket_id=${id} order by created_at,id`;
    return {
      ...ticketRow(t), description: t.description, device: t.device, operatingSystem: t.operating_system, userNote: t.user_note,
      messages: messages.map((m) => ({ id: m.id, author: m.sender_name, senderKind: m.sender_kind, body: m.body, createdAt: iso(m.created_at)! })),
      facts: session.facts, attempts: session.attempts, path: session.path.map((n) => ({ ...n, state: "known" as const })),
      notes: notes.map((n) => ({ author: n.full_name ?? "System", body: n.body, createdAt: iso(n.created_at)! })),
      pathSaved: await rpc<boolean>(tx, "ticket_path_saved", { p_ticket_id: id }),
      ...await rpc<Pick<TicketDetail, "resolution" | "pastFixes">>(tx, "get_ticket_fixes", { p_ticket_id: id }),
    };
  },
  getAssignableStaff: (tx) => rpc(tx, "get_assignable_staff"),
  assignTicket: (tx, id, person) => rpc(tx, "assign_ticket", { p_ticket_id: id, p_assignee_id: person }),
  isRouteSaved: (tx, id) => rpc(tx, "ticket_path_saved", { p_ticket_id: id }),
  updateTicket: (tx, id, patch) => rpc(tx, "update_ticket", { p_ticket_id: id, p_status: patch.status ?? null, p_priority: patch.priority ?? null, p_assign_to_me: patch.assignToMe ?? false }),
  resolveTicket: (tx, id, fix) => rpc(tx, "resolve_ticket", { p_ticket_id: id, p_resolution: fix }),
  async addNote(tx, id, body) {
    if (!body.trim()) throw new Problem(400, "Write a note before adding it");
    if (body.trim().length > 2000) throw new Problem(400, "Internal notes are limited to 2,000 characters");
    await rpc(tx, "add_ticket_note", { p_ticket_id: id, p_body: body.trim() });
  },
  getStats: (tx) => rpc(tx, "queue_stats"),
  getWhatWorks: (tx) => rpc(tx, "what_works"),
  getRoutes: (tx) => rpc(tx, "get_path_library"),
  saveRoute: (tx, id) => rpc(tx, "save_route", { p_ticket_id: id }),

  getTree: tree,
  validateTree: (tx, id) => rpc(tx, "validate_tree", { p_tree_id: id }),
  async getTreeVersions(tx, category) {
    return (await tx`select id,version,status,created_at,published_at from diagnostic_trees where category_id=${category} order by version desc`)
      .map((t) => ({ id: t.id, version: t.version, status: t.status, createdAt: iso(t.created_at)!, publishedAt: iso(t.published_at) }));
  },
  async getAdminAudit(tx, category) {
    return (await tx`select id,actor_name,action,target,created_at from admin_audit_events where category_id=${category} order by created_at desc limit 50`)
      .map((e) => ({ id: e.id, actor: e.actor_name, action: e.action, target: e.target, createdAt: iso(e.created_at)! }));
  },
  async openDraft(tx, category) { return tree(tx, await rpc<string>(tx, "open_tree_draft", { p_category_id: category })); },
  async getDiagnosisOptions(tx) {
    return (await tx`select id,key,short_label,node_label from diagnoses where is_active order by short_label`)
      .map((d) => ({ id: d.id, key: d.key, shortLabel: d.short_label, nodeLabel: d.node_label }));
  },
  async saveNode(tx, treeId, node) {
    const row = { question: node.question?.trim() ?? "", fact_label: node.factLabel?.trim() ?? "", short_label: node.shortLabel?.trim() ?? "" };
    if (!row.question || !row.fact_label || !row.short_label) throw new Problem(400, "Question, fact label, and trail label are all required");
    if (node.id) {
      const [saved] = await tx`update diagnostic_nodes set ${tx(row)} where id=${node.id} and tree_id=${treeId} returning id`;
      if (!saved) missing("That question could not be updated. Refresh the draft and try again.");
    } else {
      const key = `${row.short_label.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24)}_${Date.now().toString(36)}`;
      await tx`insert into diagnostic_nodes ${tx({ ...row, tree_id: treeId, key })}`;
    }
    return tree(tx, treeId);
  },
  async deleteNode(tx, treeId, node) {
    const [gone] = await tx`delete from diagnostic_nodes where id=${node} and tree_id=${treeId} returning id`;
    if (!gone) missing("That question could not be removed. Refresh the draft and try again.");
    return tree(tx, treeId);
  },
  async saveOption(tx, treeId, node, option) {
    if (Boolean(option.nextNodeId) === Boolean(option.diagnosisId)) throw new Problem(400, "Every answer must lead to exactly one question or diagnosis");
    const row = { label: option.label?.trim() ?? "", fact_value: option.factValue?.trim() ?? "", next_node_id: option.nextNodeId ?? null, diagnosis_id: option.diagnosisId ?? null };
    if (!row.label || !row.fact_value) throw new Problem(400, "Answer text and recorded value are required");
    if (option.id) {
      const [saved] = await tx`update diagnostic_options set ${tx(row)} where id=${option.id} and node_id=${node} returning id`;
      if (!saved) missing("That answer could not be updated. Refresh the draft and try again.");
    } else await tx`insert into diagnostic_options ${tx({ ...row, node_id: node, position: option.position ?? 0 })}`;
    return tree(tx, treeId);
  },
  async deleteOption(tx, treeId, node, option) {
    const [gone] = await tx`delete from diagnostic_options where id=${option} and node_id=${node} returning id`;
    if (!gone) missing("That answer could not be removed. Refresh the draft and try again.");
    return tree(tx, treeId);
  },
  async setRootNode(tx, treeId, node) {
    const [saved] = await tx`update diagnostic_trees set root_node_id=${node} where id=${treeId} returning id`;
    if (!saved) missing("The first question could not be changed. Refresh the draft and try again.");
    return tree(tx, treeId);
  },
  async publishTree(tx, treeId) { await rpc(tx, "publish_tree", { p_tree_id: treeId }); return tree(tx, treeId); },

  getPeople: (tx) => rpc(tx, "get_people"),
  updatePerson: (tx, id, patch) => rpc(tx, "update_person", { p_person: id, p_role: patch.role ?? null, p_disabled: patch.disabled ?? null }),
};
