import postgres from "postgres";

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}

export function database(role: "publisher" | "receiver") {
  const value = required("RESOLVE_" + role.toUpperCase() + "_DATABASE_URL");
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!["postgresql:", "postgres:"].includes(url.protocol) || url.search || url.hash ||
        !url.username || !url.password || url.pathname.length < 2 ||
        !/^[a-zA-Z0-9.-]+$|^\[::1\]$/.test(url.hostname)) {
      throw new Error();
    }
    if (process.argv.includes("--hosted")) {
      const expected = required("RESOLVE_DATABASE_HOST");
      if (local || url.hostname !== expected || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
          (role === "publisher" && new URL(required("RELAY_URL")).protocol !== "https:")) {
        throw new Error();
      }
    }
    // Bind TLS policy and the driver to the same parsed host.
    return postgres({
      host: url.hostname === "[::1]" ? "::1" : url.hostname,
      port: Number(url.port || 5432),
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      max: 2, prepare: false, connect_timeout: 5, idle_timeout: 5,
      ssl: local ? false : "verify-full",
      connection: { statement_timeout: 5000, application_name: "resolve_" + role },
      onnotice: () => {},
    });
  } catch {
    // Node URL errors may include the entire connection string in error.input.
    throw new Error("Invalid " + role + " database configuration");
  }
}
