import { createClient } from "@supabase/supabase-js";
export function required(name: string): string {
    const value = process.env[name];
    if (!value)
        throw new Error("Missing " + name);
    return value;
}
export function database() {
    return createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
        auth: { autoRefreshToken: false, persistSession: false },
        global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(5000) }) }
    });
}
