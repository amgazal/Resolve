import postgres from "postgres";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

export function connect(url: string): Sql {
  return postgres(url, { max: 10, onnotice: () => {}, connect_timeout: 10 });
}

/**
 * Run as one signed-in person. PostgreSQL's row rules and functions then decide
 * what they can see and do, exactly as they do on the hosted version. Both
 * settings end with the transaction, so nothing leaks to the next request.
 */
export function asPerson<T>(sql: Sql, id: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    return work(tx);
  }) as Promise<T>;
}

/** Roles belong to the whole server, so another Resolve database may already have created them. */
const tolerant = (text: string) => text.replace(/^create role (\w+)([^;]*);/gm,
  (_, name, rest) => `do $role$ begin if not exists (select from pg_roles where rolname='${name}') then create role ${name}${rest}; end if; end $role$;`);

export async function migrate(sql: Sql, root: string): Promise<string[]> {
  const read = async (file: string) => ({ name: path.basename(file), text: await readFile(path.join(root, file), "utf8") });
  const migrations = (await readdir(path.join(root, "supabase/migrations"))).filter((f) => f.endsWith(".sql")).sort();
  const files = await Promise.all(["server/sql/platform.sql", ...migrations.map((f) => `supabase/migrations/${f}`), "server/sql/people.sql"].map(read));
  return sql.begin(async (tx) => {
    // Replicas may start together. The second waits here, then finds nothing to do.
    await tx`select pg_advisory_xact_lock(78235701)`;
    await tx`create schema if not exists resolve_server`;
    await tx`create table if not exists resolve_server.migrations(name text primary key, applied_at timestamptz not null default now())`;
    const done = new Set((await tx<{ name: string }[]>`select name from resolve_server.migrations`).map((r) => r.name));
    const added: string[] = [];
    for (const file of files) {
      if (done.has(file.name)) continue;
      await tx.unsafe(tolerant(file.text));
      await tx`insert into resolve_server.migrations(name) values(${file.name})`;
      added.push(file.name);
    }
    return added;
  });
}
