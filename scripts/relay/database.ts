import postgres from "postgres";

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}

export function database(role: "publisher" | "receiver") {
  const url = new URL(required("RESOLVE_" + role.toUpperCase() + "_DATABASE_URL"));
  const local = ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if (url.search || !["postgresql:", "postgres:"].includes(url.protocol)) throw new Error("Invalid database URL");
  return postgres(url.href, { max: 2, prepare: false, connect_timeout: 5, idle_timeout: 5,
    ssl: local ? false : "verify-full", connection: { statement_timeout: 5000, application_name: "resolve_"+role },
    onnotice: () => {} });
}
