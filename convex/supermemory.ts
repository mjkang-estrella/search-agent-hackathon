// Supermemory is Relay's memory store. Each member has one namespace in Relay's Supermemory account, and
// the text of every memory lives there. Convex keeps a title and the Supermemory id.
// API reference: https://supermemory.ai/docs/v5/api-reference
import type { Id } from "./_generated/dataModel";

function baseUrl(): string {
  return (process.env.SUPERMEMORY_BASE_URL ?? "https://api.supermemory.ai").replace(/\/+$/, "");
}

function namespace(userId: Id<"users">): string {
  return `relay_user_${userId}`;
}

export class SupermemoryError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function call(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown> {
  const key = process.env.SUPERMEMORY_API_KEY;
  if (!key) throw new SupermemoryError("SUPERMEMORY_API_KEY is not set on the Convex deployment", 0);
  const res = await fetch(`${baseUrl()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new SupermemoryError(`Supermemory ${method} ${path.split("/").slice(0, 2).join("/")} failed with ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
  }
  return res.status === 204 ? null : await res.json().catch(() => null);
}

/** Stores one memory and returns its Supermemory document id. Supermemory indexes it in the background. */
export async function storeMemory(userId: Id<"users">, text: string, source: string | null): Promise<string> {
  const out = (await call("POST", `/ns/${namespace(userId)}/document`, {
    content: text,
    metadata: { app: "relay", ...(source ? { source } : {}) },
  })) as { id?: string } | null;
  if (!out?.id) throw new SupermemoryError("Supermemory returned no document id", 200);
  return out.id;
}

export type MemberProfile = { static: string[]; dynamic: string[] };

/** What Supermemory has learned about the member: lasting facts and recent context. Empty for a new member. */
export async function memberProfile(userId: Id<"users">): Promise<MemberProfile> {
  try {
    const out = (await call("POST", `/ns/${namespace(userId)}/profile`, {})) as
      | { profile?: { static?: { memory?: string }[]; dynamic?: { memory?: string }[] } }
      | null;
    const texts = (rows: { memory?: string }[] | undefined) => (rows ?? []).map((r) => r.memory ?? "").filter(Boolean).slice(0, 40);
    return { static: texts(out?.profile?.static), dynamic: texts(out?.profile?.dynamic) };
  } catch (e) {
    if (e instanceof SupermemoryError && e.status === 404) return { static: [], dynamic: [] };
    throw e;
  }
}

/** The original text of one memory. */
export async function readMemory(supermemoryId: string): Promise<string | null> {
  const out = (await call("GET", `/v3/documents/${encodeURIComponent(supermemoryId)}`)) as { content?: string | null } | null;
  return out?.content ?? null;
}

export async function forgetMemory(userId: Id<"users">, supermemoryId: string): Promise<void> {
  await call("DELETE", `/ns/${namespace(userId)}/document`, { ids: [supermemoryId] });
}

/** Deletes the member's namespace and everything in it. */
export async function forgetMember(userId: Id<"users">): Promise<void> {
  try {
    await call("DELETE", `/ns/${namespace(userId)}`);
  } catch (e) {
    if (e instanceof SupermemoryError && e.status === 404) return; // nothing was ever stored
    throw e;
  }
}
