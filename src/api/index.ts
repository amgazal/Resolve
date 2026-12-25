/**
 * One import site for the rest of the app. Three backends satisfy the same
 * `Api` type, so swapping them cannot silently change a payload:
 *
 *   Resolve's own server   VITE_BACKEND=server, see docs/SELF_HOSTING.md
 *   Supabase               when its public settings are present
 *   In memory              otherwise, so a fresh clone runs with no setup
 */
import type { Api } from "@/types";
import { supabaseApi, isConfigured } from "./client";
import { mockApi } from "./mockApi";
import { serverApi } from "./serverApi";

export const usingServer = import.meta.env.VITE_BACKEND === "server";
export const api: Api = usingServer ? serverApi : isConfigured ? supabaseApi : mockApi;

/** The UI mentions this once, quietly, so nobody mistakes demo data for real data. */
export const usingLiveBackend = usingServer || isConfigured;
