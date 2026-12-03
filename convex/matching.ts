// Member retrieval, the index of matchable intentions, and the two permission-separated compatibility checks.
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { embedTexts, modelTask } from "./agents";
import { isMember } from "./members";
import { pairKey } from "./secrets";
import { toNetworkCard, zCounterpartCheck, zRequesterChecks, type IntentionCard, type NetworkCard } from "../lib/contracts";
import { levelOf } from "../lib/proactiveness";
import { mentions, scrubIdentifiers } from "../lib/rules";

const TOP_PER_QUERY = 4;
// A member's own facets can fill the top results, so retrieval asks for more than it keeps.
const HITS_PER_QUERY = 24;

type FacetField = "aim" | "blocker" | "contribution";

export type RetrievalQuery = {
  label: string; // shown in the trace, e.g. "aim" or "capability: composer seeking lyrics"
  text: string;
  fields: FacetField[];
};

export type RetrievedMember = {
  intentionId: Id<"intentions">;
  userId: Id<"users">;
  intentionRevision: number;
  label: string; // names the intention, never the person
  similarity: number;
  retrievedBy: string[];
  networkCard: NetworkCard;
};

/** How a run refers to another member before an introduction: by what they are working on. */
export function memberLabel(card: { title: string }): string {
  return `a member working on "${card.title}"`;
}

/** Build retrieval queries from the intention and the inferred capabilities. */
export function retrievalQueries(card: IntentionCard, capabilities: { capability: string; memberQuery: string }[]): RetrievalQuery[] {
  const qs: RetrievalQuery[] = [{ label: "aim", text: card.aim, fields: ["aim", "contribution"] }];
  if (card.blocker) qs.push({ label: "blocker vs contributions", text: card.blocker, fields: ["contribution"] });
  if (card.contributions.length) {
    qs.push({ label: "contributions vs needs", text: card.contributions.join("; "), fields: ["blocker", "aim"] });
  }
  for (const c of capabilities) {
    qs.push({ label: `capability: ${c.capability}`, text: c.memberQuery, fields: ["aim", "contribution", "blocker"] });
  }
  return qs;
}

/** Other members' matchable intentions nearest to the queries. Never returns the requester's own. */
export async function vectorRetrieve(ctx: ActionCtx, requesterId: Id<"users">, queries: RetrievalQuery[]): Promise<RetrievedMember[]> {
  const vectors = await embedTexts(queries.map((q) => q.text));
  const scores = new Map<Id<"intentions">, { score: number; by: Set<string> }>();
  await Promise.all(
    queries.map(async (q, i) => {
      const hits = await ctx.vectorSearch("facets", "by_embedding", {
        vector: vectors[i],
        limit: HITS_PER_QUERY,
        filter: (f) => f.or(...q.fields.map((field) => f.eq("searchKey", `on:${field}`))),
      });
      const owners = await ctx.runQuery(internal.matching.facetOwners, { facetIds: hits.map((h) => h._id) });
      // A query "retrieved" an intention only when that intention is among the query's top results from other members.
      const seen = new Set<Id<"intentions">>();
      hits.forEach((h, j) => {
        const owner = owners[j];
        if (!owner || owner.userId === requesterId) return;
        const entry = scores.get(owner.intentionId) ?? { score: 0, by: new Set<string>() };
        entry.score = Math.max(entry.score, h._score);
        if (!seen.has(owner.intentionId)) {
          seen.add(owner.intentionId);
          if (seen.size <= TOP_PER_QUERY) entry.by.add(q.label);
        }
        scores.set(owner.intentionId, entry);
      });
    }),
  );
  // Recheck that each intention is still matchable for this requester after retrieval.
  const rows = await ctx.runQuery(internal.matching.matchableIntentions, { requesterId, intentionIds: [...scores.keys()] });
  return rows
    .map((r) => {
      const s = scores.get(r.intentionId)!;
      return { ...r, similarity: Math.round(s.score * 1000) / 1000, retrievedBy: [...s.by] };
    })
    .sort((a, b) => b.similarity - a.similarity);
}

export const facetOwners = internalQuery({
  args: { facetIds: v.array(v.id("facets")) },
  handler: async (ctx, { facetIds }) =>
    Promise.all(facetIds.map(async (id) => {
      const f = await ctx.db.get(id);
      return f ? { intentionId: f.intentionId, userId: f.userId } : null;
    })),
});

/** True when the intention is open to other members: approved, not private, and its owner is still a member. */
export function isOpen(intention: Doc<"intentions">, owner: Doc<"users"> | null): boolean {
  return intention.status === "approved" && intention.audience === "network" && isMember(owner);
}

/** True when a new search may find this intention. A member who paused proposals is not found, but stays indexed. */
export function isMatchable(intention: Doc<"intentions">, owner: Doc<"users"> | null): boolean {
  return isOpen(intention, owner) && levelOf(owner?.proactiveness).level > 0;
}

export type Identifiers = { terms: string[]; nameParts: string[] };

/** What must not reach another member before both accept: the owner's name and what their agent marked private. */
export function identifyingTerms(intention: Pick<Doc<"intentions">, "blockedTerms">, owner: Doc<"users"> | null): Identifiers {
  const name = owner?.name?.trim() ?? "";
  const marked = intention.blockedTerms.map((t) => t.trim());
  return {
    terms: [...marked, name].filter((t) => t.length >= 3),
    // Removed only as written: single names, and two-letter private terms such as "GE", which would otherwise
    // also remove everyday words like "it" or "us".
    nameParts: [...name.split(/\s+/), ...marked.filter((t) => t.length === 2)].filter((t) => t.length >= 2),
  };
}

/** Removes one or more members' identifiers from a text. */
export function hideIdentifiers(text: string, ...who: Identifiers[]): string {
  return scrubIdentifiers(text, who.flatMap((w) => w.terms), who.flatMap((w) => w.nameParts));
}

/** The card another member's search and agent may read, with identifiers removed. */
export function blindNetworkCard(intention: Doc<"intentions">, owner: Doc<"users"> | null): NetworkCard {
  const who = identifyingTerms(intention, owner);
  const clean = (t: string) => hideIdentifiers(t, who);
  const card = toNetworkCard(intention.card);
  return {
    ...card,
    title: clean(card.title),
    aim: clean(card.aim),
    blocker: card.blocker === null ? null : clean(card.blocker),
    contributions: card.contributions.map(clean),
    timing: card.timing === null ? null : clean(card.timing),
    hardConstraints: card.hardConstraints.map((c) => ({ ...c, label: clean(c.label), value: c.value === null ? null : clean(c.value) })),
    softConstraints: card.softConstraints.map((c) => ({ ...c, label: clean(c.label), value: c.value === null ? null : clean(c.value) })),
  };
}

export const matchableIntentions = internalQuery({
  args: { requesterId: v.id("users"), intentionIds: v.array(v.id("intentions")) },
  handler: async (ctx, { requesterId, intentionIds }) => {
    const out: Omit<RetrievedMember, "similarity" | "retrievedBy">[] = [];
    const blocked = new Map<Id<"users">, boolean>();
    for (const id of intentionIds) {
      const it = await ctx.db.get(id);
      if (!it || it.userId === requesterId) continue;
      const owner = await ctx.db.get(it.userId);
      if (!isMatchable(it, owner)) continue;
      if (!blocked.has(it.userId)) {
        const key = pairKey(requesterId, it.userId);
        blocked.set(it.userId, (await ctx.db.query("blocks").withIndex("by_pair", (q) => q.eq("pairKey", key)).first()) !== null);
      }
      if (blocked.get(it.userId)) continue;
      const networkCard = blindNetworkCard(it, owner);
      out.push({ intentionId: it._id, userId: it.userId, intentionRevision: it.revision, label: memberLabel(networkCard), networkCard });
    }
    return out;
  },
});

// ---------- Index ----------

function facetTexts(card: IntentionCard): { field: FacetField; text: string }[] {
  const out: { field: FacetField; text: string }[] = [{ field: "aim", text: card.aim }];
  if (card.blocker) out.push({ field: "blocker", text: card.blocker });
  for (const c of card.contributions) out.push({ field: "contribution", text: c });
  return out.filter((f) => f.text.trim().length > 0).slice(0, 8);
}

export async function removeFacets(ctx: MutationCtx, intentionId: Id<"intentions">): Promise<void> {
  for (const f of await ctx.db.query("facets").withIndex("by_intention", (q) => q.eq("intentionId", intentionId)).collect()) await ctx.db.delete(f._id);
}

export const forIndexing = internalQuery({
  args: { intentionId: v.id("intentions") },
  handler: async (ctx, { intentionId }) => {
    const it = await ctx.db.get(intentionId);
    // A paused member stays indexed, so resuming needs no reindex. Retrieval skips them while they are paused.
    if (!it || !isOpen(it, await ctx.db.get(it.userId))) return null;
    return { revision: it.revision, card: it.card };
  },
});

/** Brings the retrieval index in line with one intention: its current facets when matchable, none otherwise. */
export const indexIntention = internalAction({
  args: { intentionId: v.id("intentions") },
  handler: async (ctx, { intentionId }): Promise<void> => {
    const it = await ctx.runQuery(internal.matching.forIndexing, { intentionId });
    if (!it) {
      await ctx.runMutation(internal.matching.replaceFacets, { intentionId, revision: 0, facets: [] });
      return;
    }
    const texts = facetTexts(it.card);
    const vectors = await embedTexts(texts.map((t) => t.text));
    await ctx.runMutation(internal.matching.replaceFacets, {
      intentionId, revision: it.revision, facets: texts.map((t, i) => ({ ...t, embedding: vectors[i] })),
    });
  },
});

export const replaceFacets = internalMutation({
  args: {
    intentionId: v.id("intentions"),
    revision: v.number(),
    facets: v.array(v.object({ field: v.union(v.literal("aim"), v.literal("blocker"), v.literal("contribution")), text: v.string(), embedding: v.array(v.float64()) })),
  },
  handler: async (ctx, { intentionId, revision, facets }) => {
    const it = await ctx.db.get(intentionId);
    // A paused member keeps their facets, as forIndexing says. Retrieval skips them while they are paused.
    if (!it || !isOpen(it, await ctx.db.get(it.userId))) return removeFacets(ctx, intentionId);
    // The intention changed while its texts were being embedded. The call for the newer revision indexes it,
    // and this older call must not touch what that one wrote.
    if (it.revision !== revision) return;
    await removeFacets(ctx, intentionId);
    for (const f of facets) {
      await ctx.db.insert("facets", { intentionId, userId: it.userId, field: f.field, searchKey: `on:${f.field}`, text: f.text, embedding: f.embedding, revision });
    }
  },
});

/** The counterpart check may read the other member's private constraints. Never returned to a client. */
export const counterpartContext = internalQuery({
  args: { intentionId: v.id("intentions") },
  handler: async (ctx, { intentionId }) => {
    const it = await ctx.db.get(intentionId);
    if (!it) return null;
    return { card: it.card, matchable: isMatchable(it, await ctx.db.get(it.userId)) };
  },
});

// ---------- Checks ----------

function cardText(c: NetworkCard): string {
  return [
    `Aim: ${c.aim}`,
    `Needs: ${c.blocker ?? "unknown"}`,
    `Offers: ${c.contributions.join("; ") || "none stated"}`,
    `Timing: ${c.timing ?? "unknown"}`,
    `Hard constraints: ${c.hardConstraints.map((x) => `${x.label}: ${x.value ?? "unknown"}`).join("; ") || "none"}`,
    `Preferences: ${c.softConstraints.map((x) => `${x.label}: ${x.value ?? "unknown"}`).join("; ") || "none"}`,
  ].join("\n");
}

/** Requester-side check. Sees the requester's own card and only the network fields of each candidate. */
export async function requesterChecks(
  ctx: ActionCtx,
  requester: IntentionCard,
  candidates: { alias: string; card: NetworkCard }[],
  offer = false,
) {
  if (candidates.length === 0) return [];
  const { value } = await modelTask(ctx, {
    key: "requester_checks",
    agent: "requester",
    schema: zRequesterChecks,
    prompt: `Check each candidate member against the requester's intention. Shared interests alone are not enough: mark relevant=false when the candidate's intention would not help or be helped by the requester.
Complementary intentions are relevant: the requester's contribution meets the candidate's need, the candidate's contribution meets the requester's need, or both share the same aim. Who starts the collaboration does not matter.${offer ? "\nThe requester is OFFERING this. A candidate who offers or sells the same thing is a competitor: mark relevant=false. Relevant candidates are people who need it." : ""}
For every requester hard constraint, return meets, conflicts, or unknown. Use unknown when the candidate's card does not state the fact. Do not infer availability from interests.

Requester:
${cardText(requester)}
Private requester constraints (use for checking only): ${requester.privateConstraints.map((x) => `${x.label}: ${x.value ?? "unknown"}`).join("; ") || "none"}

Candidates:
${candidates.map((c) => `<candidate id="${c.alias}">\n${cardText(c.card)}\n</candidate>`).join("\n")}`,
  });
  return value.checks;
}

/**
 * Counterpart-side check for one candidate. It sees the other member's private constraints and only the
 * requester's network fields. Its shared note is the only part the requester's side ever reads.
 */
export async function counterpartCheck(ctx: ActionCtx, args: { memberIntentionId: Id<"intentions">; requesterCard: NetworkCard }) {
  const member = await ctx.runQuery(internal.matching.counterpartContext, { intentionId: args.memberIntentionId });
  if (!member) throw new Error("Counterpart intention is unavailable");
  if (!member.matchable) {
    return { outcome: "decline" as const, reasonForMember: "This intention is no longer open to matching", sharedNote: "This member is not available.", questions: [] };
  }
  const { value } = await modelTask(ctx, {
    key: "counterpart_check",
    agent: "counterpart",
    schema: zCounterpartCheck,
    prompt: `You represent this member. Decide whether a connection with the requester suits them.
- compatible: their intention and constraints fit.
- needs_input: plausible, but a stated fact is missing. Ask for it.
- decline: a hard or private constraint rules it out, or the request does not serve their intention.

Member intention (private to you):
${cardText(toNetworkCard(member.card))}
Member private constraints: ${member.card.privateConstraints.map((x) => `${x.label}: ${x.value ?? "unknown"}`).join("; ") || "none"}

Requester (the fields they share with the network):
${cardText(args.requesterCard)}

reasonForMember is shown only to your member: say in one or two sentences why this could be worth their time.
sharedNote and questions are all the requester's side will read. In both, do not mention private constraints, even indirectly, and never name or describe who the member is.`,
  });
  // Field-level guard: drop a shared note or a question that repeats a private constraint value.
  // A short value such as "$80" counts too, so the match is on whole words.
  const privateValues = member.card.privateConstraints.map((c) => c.value).filter((val): val is string => !!val);
  const leaks = (t: string) => privateValues.some((val) => mentions(t, val));
  return {
    ...value,
    sharedNote: leaks(value.sharedNote) ? "This member's agent responded, but its note referenced a private detail and was withheld." : value.sharedNote,
    questions: value.questions.filter((q) => !leaks(q)),
  };
}
