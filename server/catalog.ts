import type { Tx } from "./database";
import { CATEGORIES } from "../src/data/categories";
import { DIAGNOSES } from "../src/data/diagnoses";
import { TREES } from "../src/data/trees";

/** Give a new organization the built-in questions and fixes to start from. */
export async function addStarterCatalog(tx: Tx, org: string) {
  const diagnoses: Record<string, string> = {};
  for (const [key, d] of Object.entries(DIAGNOSES)) {
    const [row] = await tx`insert into diagnoses ${tx({ org_id: org, key, title: d.title, short_label: d.short, node_label: d.node, default_priority: d.priority })} returning id`;
    diagnoses[key] = row!.id;
    await tx`insert into troubleshooting_steps ${tx(d.steps.map(([title, detail], i) => ({ diagnosis_id: row!.id, position: i + 1, title, detail })))}`;
  }
  for (const [position, c] of CATEGORIES.entries()) {
    const [category] = await tx`insert into diagnostic_categories ${tx({ org_id: org, slug: c.slug, label: c.label, short_label: c.shortLabel, hint: c.hint, icon: c.icon, position })} returning id`;
    const spec = TREES[c.slug];
    if (!spec) continue;
    const [tree] = await tx`insert into diagnostic_trees ${tx({ category_id: category!.id, version: 1, status: "draft", root_label: spec.rootLabel })} returning id`;
    const nodes: Record<string, string> = {};
    for (const [index, [key, n]] of Object.entries(spec.nodes).entries()) {
      const [row] = await tx`insert into diagnostic_nodes ${tx({ tree_id: tree!.id, key, question: n[0], fact_label: n[1], short_label: n[2], position: index })} returning id`;
      nodes[key] = row!.id;
    }
    for (const [key, n] of Object.entries(spec.nodes)) {
      await tx`insert into diagnostic_options ${tx(n[3].map(([label, fact_value, target], i) => ({
        node_id: nodes[key]!, label, fact_value, position: i,
        next_node_id: target.startsWith("node:") ? nodes[target.slice(5)]! : null,
        diagnosis_id: target.startsWith("dx:") ? diagnoses[target.slice(3)]! : null,
      })))}`;
    }
    await tx`update diagnostic_trees set root_node_id=${nodes[spec.root]!}, status='published', published_at=now() where id=${tree!.id}`;
  }
}
