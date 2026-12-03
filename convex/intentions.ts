// Memories, the intentions extracted from them, solution plans, and the automatic search that follows.
// Connecting an agent is the member's standing consent, so an extracted intention is matchable at once
// unless it is about a sensitive topic.
import { ConvexError, v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { modelName, modelTask } from "./agents";
import { createRun } from "./discovery";
import { removeFacets } from "./matching";
import { withdrawForIntention } from "./matchmaker";
import { isMember, requireMemberId, requireMember, requireMemberInAction } from "./members";
import { forgetMemory, memberProfile, readMemory, storeMemory, type MemberProfile } from "./supermemory";
import { vIntentionCard } from "./validators";
import { PROMPT_VERSION, zExtraction, zSolutionPlan, type IntentionCard } from "../lib/contracts";
import { guardQuery, quoteExists, sensitiveTopic } from "../lib/rules";

const EMAIL_G = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Each memory starts several model calls and a web search, so a member's daily number is capped. */
function dailyMemoryLimit(): number {
  return Number(process.env.DAILY_MEMORY_LIMIT ?? 40);
}

async function ownedIntention(ctx: QueryCtx, intentionId: Id<"intentions">): Promise<Doc<"intentions">> {
  const member = await requireMember(ctx);
  const intention = await ctx.db.get(intentionId);
  if (!intention || intention.userId !== member._id) throw new ConvexError("Intention not found");
  return intention;
}

// ---------- Saving a memory ----------

const vDraft = v.object({
  kind: v.union(v.literal("need"), v.literal("offer")),
  inferred: v.boolean(),
  basis: v.union(v.string(), v.null()),
  sensitive: v.union(v.string(), v.null()),
  card: vIntentionCard,
  evidence: v.array(v.object({ quote: v.string(), field: v.any(), verified: v.boolean() })),
  questions: v.array(v.string()),
  blockedTerms: v.array(v.string()),
});

function profileBlock(profile: MemberProfile): string {
  const lines = [...profile.static, ...profile.dynamic].slice(0, 30);
  return lines.length ? `\n<profile>\n${lines.map((l) => `- ${l}`).join("\n")}\n</profile>` : "";
}

/**
 * The category that keeps a card out of member matching, from the model's flag or the word check behind it.
 * The word check reads every field another member could see.
 */
export function sensitivityOf(sensitive: string | null, card: Omit<IntentionCard, "topics" | "privateConstraints">): string | null {
  const shown = [card.title, card.aim, card.blocker, ...card.contributions, card.timing, ...[...card.hardConstraints, ...card.softConstraints].flatMap((c) => [c.label, c.value])];
  return sensitive ?? sensitiveTopic(shown.filter(Boolean).join(". "));
}

/**
 * Stores one memory in Supermemory, extracts up to three intentions from it, and starts a search for each.
 * Returns the new intention ids.
 */
export async function saveMemory(ctx: ActionCtx, args: { userId: Id<"users">; text: string; source: string | null }): Promise<Id<"intentions">[]> {
  const text = args.text.trim();
  if (text.length < 20) throw new ConvexError("Add at least a sentence");
  if (text.length > 8000) throw new ConvexError("A memory is limited to 8,000 characters");
  const used: number = await ctx.runQuery(internal.intentions.memoriesToday, { userId: args.userId });
  if (used >= dailyMemoryLimit()) throw new ConvexError(`Relay takes up to ${dailyMemoryLimit()} memories a day per member. Try again tomorrow.`);

  const supermemoryId = await storeMemory(args.userId, text, args.source);
  try {
    // The profile is background only. A memory is still saved when Supermemory cannot return one.
    const profile = await memberProfile(args.userId).catch(() => ({ static: [], dynamic: [] }));
    const { value } = await modelTask(ctx, {
      key: "extraction",
      agent: "requester",
      schema: zExtraction,
      prompt: `Read the person's memory below and extract the distinct things they are trying to do. Return one to three intentions; most memories hold one or two. Do not split one goal into steps.

Rules for each intention:
- kind: need when they want something, offer when they could give something to others. Selling, lending, or giving away something they own is an offer.
- A memory may state no goal, only an interest, skill, habit, or spare resource ("my 3D printer sits idle"). Then propose an offer: what they could do for people who need it. Set inferred to true. A skill they rarely use or miss using is an offer too: "I speak Korean but rarely use it" becomes "Help Korean learners practice".
- title: 2 to 5 plain words, starting with a verb, e.g. "Turn a poem into a song".
- aim: what they are trying to achieve. blocker: what would help them move forward. contributions: what they could offer others.
- hardConstraints make a connection unusable if violated (schedule, budget ceiling, location, language). softConstraints are preferences.
- privateConstraints are personal details that matter for matching but should not be shown to other members (health, employer, family). Keep them out of every other field.
- topics are generic public phrases (e.g. "songwriting collaboration", "ESP32 I2C sensor"). No names, emails, street addresses, or private details.
- evidence quotes must be copied exactly from the memory, not from the profile.
- blockedTerms: names of people, emails, phone numbers, street addresses, employers, and health details that must never appear in a public web query. Never block cities, neighborhoods, countries, or general topics: they make searches useful.
- questions: at most two, only about missing facts that would change which options fit. Leave unknown values null rather than guessing.
- sensitive: set the category when the intention itself is about the person's health, money trouble, a personal relationship, their housing situation, their travel dates, or where they are. Such an intention is never shown to other members. Otherwise null.
- The profile, when present, is background about the same person. Use it to fill constraints the memory leaves out. Do not extract intentions from the profile alone.

<memory>
${text}
</memory>${profileBlock(profile)}`,
    });
    const emails = text.match(EMAIL_G) ?? [];
    return await ctx.runMutation(internal.intentions.insertMemory, {
      userId: args.userId,
      title: value.memoryTitle.slice(0, 80),
      source: args.source,
      supermemoryId,
      drafts: value.intentions.map((d) => ({
        kind: d.kind,
        inferred: d.inferred,
        basis: null,
        sensitive: d.sensitive,
        card: {
          title: d.title, aim: d.aim, blocker: d.blocker, contributions: d.contributions, timing: d.timing, topics: d.topics,
          hardConstraints: d.hardConstraints, softConstraints: d.softConstraints, privateConstraints: d.privateConstraints,
        },
        // The quote is a piece of the memory, so it is checked here and not kept. Convex records only that it matched.
        evidence: d.evidence.map((e) => ({ field: e.field, quote: "", verified: quoteExists(e.quote, text) })),
        questions: d.questions.slice(0, 2),
        blockedTerms: [...new Set([...d.blockedTerms, ...emails])],
      })),
    });
  } catch (e) {
    // Nothing in Relay points at the stored text, so it is removed rather than left behind.
    await forgetMemory(args.userId, supermemoryId).catch(() => {});
    throw e;
  }
}

/** A member adds a memory on the site. */
export const addMemory = action({
  args: { text: v.string() },
  returns: v.array(v.id("intentions")),
  handler: async (ctx, { text }): Promise<Id<"intentions">[]> => saveMemory(ctx, { userId: await requireMemberInAction(ctx), text, source: null }),
});

/** A member's agent saves a memory through the connector. */
export const ingestMemory = internalAction({
  args: { userId: v.id("users"), text: v.string(), source: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<Id<"intentions">[]> => saveMemory(ctx, args),
});

export const memoriesToday = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    // saveMemory asks this first, so the text of someone who is no longer a member is never sent anywhere.
    await requireMemberId(ctx, userId);
    return (await ctx.db.query("memories").withIndex("by_user_created_at", (q) => q.eq("userId", userId).gt("createdAt", Date.now() - DAY_MS)).take(dailyMemoryLimit() + 1)).length;
  },
});

/** Stores intentions and starts the search and the matching index for each. */
export async function insertIntentions(
  ctx: MutationCtx,
  userId: Id<"users">,
  memoryId: Id<"memories"> | null,
  drafts: (typeof vDraft.type)[],
): Promise<Id<"intentions">[]> {
  const now = Date.now();
  const ids: Id<"intentions">[] = [];
  for (const d of drafts) {
    const sensitive = sensitivityOf(d.sensitive, d.card);
    const id = await ctx.db.insert("intentions", {
      userId,
      memoryId,
      status: "approved",
      audience: sensitive ? "private" : "network",
      sensitive,
      revision: 1,
      card: d.card,
      evidence: d.evidence,
      questions: d.questions,
      blockedTerms: d.blockedTerms,
      kind: d.kind,
      inferred: d.inferred,
      basis: d.basis,
      auto: { state: "planning", error: null, attempt: now },
      createdAt: now,
      updatedAt: now,
    });
    ids.push(id);
    await ctx.scheduler.runAfter(0, internal.intentions.autoDiscover, { intentionId: id });
    await ctx.scheduler.runAfter(PLANNING_LIMIT_MS, internal.intentions.planningDeadline, { intentionId: id, attempt: now });
    if (!sensitive) await ctx.scheduler.runAfter(0, internal.matching.indexIntention, { intentionId: id });
  }
  return ids;
}

export const insertMemory = internalMutation({
  args: { userId: v.id("users"), title: v.string(), source: v.union(v.string(), v.null()), supermemoryId: v.string(), drafts: v.array(vDraft) },
  returns: v.array(v.id("intentions")),
  handler: async (ctx, args) => {
    // The model call before this write takes a while. The account may have been deleted, or the day's limit
    // reached by another save, in the meantime. Throwing makes saveMemory remove the stored text again.
    if (!isMember(await ctx.db.get(args.userId))) throw new ConvexError("This account is no longer on Relay");
    const today = await ctx.db.query("memories").withIndex("by_user_created_at", (q) => q.eq("userId", args.userId).gt("createdAt", Date.now() - DAY_MS)).take(dailyMemoryLimit() + 1);
    if (today.length >= dailyMemoryLimit()) throw new ConvexError(`Relay takes up to ${dailyMemoryLimit()} memories a day per member. Try again tomorrow.`);
    const memoryId = await ctx.db.insert("memories", { userId: args.userId, title: args.title, source: args.source, supermemoryId: args.supermemoryId, createdAt: Date.now() });
    return insertIntentions(ctx, args.userId, memoryId, args.drafts);
  },
});

/**
 * One-off cleanup: intentions saved before this version kept the quotes the model took from the memory.
 * Run it once after deploying. It returns how many intentions it changed, and 0 when there is nothing left.
 */
export const dropStoredQuotes = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    let changed = 0;
    for await (const it of ctx.db.query("intentions")) {
      if (!it.evidence.some((e) => e.quote)) continue;
      await ctx.db.patch(it._id, { evidence: it.evidence.map((e) => ({ ...e, quote: "" })) });
      if (++changed === 200) break;
    }
    return changed;
  },
});

export const insertIdeas = internalMutation({
  args: { userId: v.id("users"), drafts: v.array(vDraft) },
  returns: v.array(v.id("intentions")),
  handler: async (ctx, args) => (isMember(await ctx.db.get(args.userId)) ? insertIntentions(ctx, args.userId, null, args.drafts) : []),
});

export const listMemoriesForAgent = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    await requireMemberId(ctx, userId);
    const rows = await ctx.db.query("memories").withIndex("by_user_created_at", (q) => q.eq("userId", userId)).order("desc").take(50);
    return Promise.all(rows.map(async (m) => ({
      title: m.title,
      source: m.source,
      savedAt: new Date(m.createdAt).toISOString(),
      intentions: (await ctx.db.query("intentions").withIndex("by_memory", (q) => q.eq("memoryId", m._id)).collect()).map((i) => i.card.title),
    })));
  },
});

export const memoryForOwner = internalQuery({
  args: { userId: v.id("users"), memoryId: v.id("memories") },
  handler: async (ctx, { userId, memoryId }) => {
    const m = await ctx.db.get(memoryId);
    return m && m.userId === userId ? m : null;
  },
});

/** The original text of one of the member's memories, read from Supermemory. */
export const readMemoryText = action({
  args: { memoryId: v.id("memories") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { memoryId }): Promise<string | null> => {
    const userId = await requireMemberInAction(ctx);
    const memory: Doc<"memories"> | null = await ctx.runQuery(internal.intentions.memoryForOwner, { userId, memoryId });
    if (!memory) throw new ConvexError("Memory not found");
    return memory.supermemoryId ? await readMemory(memory.supermemoryId) : null;
  },
});

// ---------- Search ----------

/** Plans an intention, keeps the public queries that pass the outbound guard, and starts a run. */
export const autoDiscover = internalAction({
  args: { intentionId: v.id("intentions") },
  handler: async (ctx, { intentionId }): Promise<void> => {
    const intention: Doc<"intentions"> | null = await ctx.runQuery(internal.intentions.getForPlanning, { intentionId });
    if (!intention || intention.status !== "approved") return;
    try {
      const { value, proposedQueries, rejectedQueries, peopleQueries } = await solutionPlan(ctx, intention.card, intention.blockedTerms);
      if (!proposedQueries.length) throw new Error("Every proposed query was blocked by the outbound guard");
      const planId = await ctx.runMutation(internal.intentions.insertPlan, {
        intentionId, revision: intention.revision, hypotheses: value.hypotheses, capabilities: value.capabilities,
        proposedQueries, peopleQueries, rejectedQueries, model: modelName(),
      });
      await ctx.runMutation(internal.intentions.startRun, { intentionId, planId });
    } catch (e) {
      await ctx.runMutation(internal.intentions.planningFailed, { intentionId, attempt: intention.auto.attempt, error: (e as Error).message });
    }
  },
});

/** Planning takes well under a minute. After ten it has died, and the member may start the search again. */
const PLANNING_LIMIT_MS = 10 * 60_000;

/**
 * Records that one planning attempt failed. `attempt` is the value stored in `auto.attempt` when it began.
 * A later edit, restore, or "Search again" starts a new attempt, and an older one that reports back says nothing
 * about it. Only starting an attempt changes the stored value, so other changes to the intention do not cancel it.
 */
export const planningFailed = internalMutation({
  args: { intentionId: v.id("intentions"), attempt: v.optional(v.number()), error: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { intentionId, attempt, error }) => {
    const intention = await ctx.db.get(intentionId);
    if (!intention || intention.auto.state !== "planning" || intention.auto.attempt !== attempt) return false;
    await ctx.db.patch(intentionId, { auto: { state: "failed", error } });
    return true;
  },
});

/** Ends a planning attempt that never reported back, so the board stops waiting and offers "Search again". */
export const planningDeadline = internalMutation({
  args: { intentionId: v.id("intentions"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { intentionId, attempt }) => {
    const intention = await ctx.db.get(intentionId);
    if (!intention || intention.auto.state !== "planning" || intention.auto.attempt !== attempt) return null;
    await ctx.db.patch(intentionId, { auto: { state: "failed", error: "Planning did not finish" } });
    return null;
  },
});

export const startRun = internalMutation({
  args: { intentionId: v.id("intentions"), planId: v.id("solutionPlans") },
  handler: async (ctx, { intentionId, planId }) => {
    const intention = await ctx.db.get(intentionId);
    const plan = await ctx.db.get(planId);
    if (!intention || !plan || intention.status !== "approved" || plan.revision !== intention.revision) return;
    if (!isMember(await ctx.db.get(intention.userId))) return;
    const briefId = await ctx.db.insert("searchBriefs", {
      intentionId,
      revision: intention.revision,
      planId,
      sharedTopics: intention.card.topics.filter((t) => !guardQuery(t, intention.blockedTerms)),
      initialQueries: plan.proposedQueries.slice(0, 6),
      allowExpansion: true,
      blockedTerms: intention.blockedTerms,
      approvedAt: Date.now(),
    });
    await createRun(ctx, { intention, briefId });
    await ctx.db.patch(intentionId, { auto: { state: "started", error: null } });
  },
});

/** Plans and searches again for the intention as it stands, and refreshes its place in member matching. */
async function restart(ctx: MutationCtx, intentionId: Id<"intentions">): Promise<void> {
  // The time planning began names this attempt. An older attempt that reports back later is ignored.
  const attempt = Date.now();
  await ctx.db.patch(intentionId, { auto: { state: "planning", error: null, attempt }, updatedAt: attempt });
  await ctx.scheduler.runAfter(0, internal.intentions.autoDiscover, { intentionId });
  await ctx.scheduler.runAfter(PLANNING_LIMIT_MS, internal.intentions.planningDeadline, { intentionId, attempt });
  await ctx.scheduler.runAfter(0, internal.matching.indexIntention, { intentionId });
}

/** Runs one intention's search again. */
export const searchAgain = mutation({
  args: { intentionId: v.id("intentions") },
  handler: async (ctx, { intentionId }) => {
    const intention = await ownedIntention(ctx, intentionId);
    if (intention.status !== "approved") throw new ConvexError("Restore this intention before searching again");
    const run = await ctx.db
      .query("runs")
      .withIndex("by_intention_revision", (q) => q.eq("intentionId", intention._id).eq("revision", intention.revision))
      .order("desc")
      .first();
    if (intention.auto.state === "planning" || run?.status === "running") throw new ConvexError("A search for this intention is already running");
    await restart(ctx, intention._id);
  },
});

// ---------- Owner view and edits ----------

export const getIntention = query({
  args: { intentionId: v.id("intentions") },
  handler: async (ctx, { intentionId }) => {
    const intention = await ownedIntention(ctx, intentionId);
    const plan = await ctx.db
      .query("solutionPlans")
      .withIndex("by_intention_revision", (q) => q.eq("intentionId", intentionId).eq("revision", intention.revision))
      .order("desc")
      .first();
    return {
      _id: intention._id,
      memoryId: intention.memoryId,
      status: intention.status,
      audience: intention.audience,
      sensitive: intention.sensitive,
      revision: intention.revision,
      kind: intention.kind,
      inferred: intention.inferred,
      basis: intention.basis,
      card: intention.card,
      evidence: intention.evidence,
      questions: intention.questions,
      blockedTerms: intention.blockedTerms,
      plan: plan && { hypotheses: plan.hypotheses, capabilities: plan.capabilities, proposedQueries: plan.proposedQueries, rejectedQueries: plan.rejectedQueries, model: plan.model },
    };
  },
});

/** The owner edits a card. The new revision is searched and matched again, and proposals built on the old one are withdrawn. */
export const updateIntention = mutation({
  args: { intentionId: v.id("intentions"), expectedRevision: v.number(), card: vIntentionCard, answeredQuestions: v.optional(v.array(v.string())) },
  returns: v.number(),
  handler: async (ctx, args) => {
    const intention = await ownedIntention(ctx, args.intentionId);
    if (intention.revision !== args.expectedRevision) throw new ConvexError("This intention changed. Reload before editing.");
    const revision = intention.revision + 1;
    const sensitive = sensitivityOf(intention.sensitive, args.card);
    await ctx.db.patch(intention._id, {
      card: args.card,
      revision,
      sensitive,
      audience: sensitive ? "private" : intention.audience,
      questions: intention.questions.filter((q) => !(args.answeredQuestions ?? []).includes(q)),
    });
    // The old card leaves the matching index now. The new one is indexed again below unless it turned sensitive.
    await removeFacets(ctx, intention._id);
    await withdrawForIntention(ctx, intention);
    if (intention.status === "approved") await restart(ctx, intention._id);
    return revision;
  },
});

/** Hide an intention, withdraw it, or bring it back. A hidden or withdrawn intention leaves matching at once. */
export const setIntentionStatus = mutation({
  args: { intentionId: v.id("intentions"), status: v.union(v.literal("approved"), v.literal("hidden"), v.literal("withdrawn")) },
  handler: async (ctx, { intentionId, status }) => {
    const intention = await ownedIntention(ctx, intentionId);
    if (intention.status === status) return;
    await ctx.db.patch(intention._id, { status, updatedAt: Date.now() });
    if (status === "approved") {
      await restart(ctx, intention._id);
    } else {
      await removeFacets(ctx, intention._id);
      await withdrawForIntention(ctx, intention);
    }
  },
});

/** Keep an intention to yourself, or open it to member matching. A sensitive intention always stays private. */
export const setAudience = mutation({
  args: { intentionId: v.id("intentions"), audience: v.union(v.literal("network"), v.literal("private")) },
  handler: async (ctx, { intentionId, audience }) => {
    const intention = await ownedIntention(ctx, intentionId);
    if (intention.audience === audience) return;
    if (audience === "network" && intention.sensitive) throw new ConvexError("This intention is about a sensitive topic, so Relay keeps it out of member matching");
    await ctx.db.patch(intention._id, { audience, updatedAt: Date.now() });
    if (audience === "private") {
      await removeFacets(ctx, intention._id);
      await withdrawForIntention(ctx, intention);
    } else if (intention.status === "approved") {
      await restart(ctx, intention._id);
    }
  },
});

// ---------- Solution planning ----------

export const getForPlanning = internalQuery({
  args: { intentionId: v.id("intentions") },
  handler: async (ctx, { intentionId }) => ctx.db.get(intentionId),
});

/** Solution and search planning from general knowledge. No web search. Queries pass the outbound guard. */
export async function solutionPlan(ctx: ActionCtx, c: IntentionCard, blockedTerms: string[]) {
  const { value } = await modelTask(ctx, {
    key: "solution_plan",
    agent: "requester",
    schema: zSolutionPlan,
    prompt: `Propose ways this person could fulfill their intention, and who could help. Use general knowledge. Do not assume any website exists.

Intention:
- Aim: ${c.aim}
- Blocker: ${c.blocker ?? "unknown"}
- Can contribute: ${c.contributions.join("; ") || "none stated"}
- Timing: ${c.timing ?? "unknown"}
- Hard constraints: ${c.hardConstraints.map((x) => `${x.label}: ${x.value ?? "unknown"}`).join("; ") || "none"}
- Soft preferences: ${c.softConstraints.map((x) => `${x.label}: ${x.value ?? "unknown"}`).join("; ") || "none"}

If the intention is an offer (something the person could give), the ways forward are people and places that need it: requests, gigs, posts asking for help, and members who want to delegate it, for pay, a trade, or goodwill.

Return:
- hypotheses: 2 to 5 distinct ways forward. Mark each as a public resource (an existing service, group, listing, event, open request, or project), a member connection (a person who could work with them), or either.
- capabilities: 1 to 4 counterpart roles or capabilities. memberQuery describes the intention such a member would have written, e.g. "composer with unfinished melodies looking for a lyricist".
- publicQueries: 3 to 6 web queries that would find current public evidence for these hypotheses: real collaboration requests, groups, services, events, issues, or listings. Build them only from these topics and generic words: ${c.topics.join(", ")}. Never include names, emails, street addresses, or private details. A city name is allowed only if it appears in a hard constraint.
- peopleQueries: 0 to 2 social media searches (X, TikTok, Reddit, Instagram, Facebook, LinkedIn), phrased the way the right person would post. For a need, find people who have the experience. For an offer, find people asking for exactly this help. Same privacy rules.`,
  });
  const rejectedQueries: { query: string; reason: string }[] = [];
  const proposedQueries: string[] = [];
  // A blocked term is removed from the query. The query is kept if what remains passes the guard.
  const scrub = (q: string) => {
    let out = q;
    for (const t of blockedTerms) out = out.replace(new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), " ");
    out = out.replace(/\s+/g, " ").trim();
    return out.split(" ").length >= 3 && !guardQuery(out, blockedTerms) ? out : null;
  };
  for (const q of value.publicQueries) {
    const reason = guardQuery(q, blockedTerms);
    const kept = reason ? scrub(q) : q;
    if (kept) proposedQueries.push(kept);
    else rejectedQueries.push({ query: q, reason: reason! });
  }
  const peopleQueries = value.peopleQueries.map((q) => (guardQuery(q, blockedTerms) ? scrub(q) : q)).filter((q): q is string => !!q);
  return { value, proposedQueries, rejectedQueries, peopleQueries };
}

export const insertPlan = internalMutation({
  args: {
    intentionId: v.id("intentions"),
    revision: v.number(),
    hypotheses: v.array(v.object({ solution: v.string(), path: v.union(v.literal("public_resource"), v.literal("member_connection"), v.literal("either")), rationale: v.string() })),
    capabilities: v.array(v.object({ capability: v.string(), rationale: v.string(), memberQuery: v.string() })),
    proposedQueries: v.array(v.string()),
    peopleQueries: v.array(v.string()),
    rejectedQueries: v.array(v.object({ query: v.string(), reason: v.string() })),
    model: v.string(),
  },
  returns: v.id("solutionPlans"),
  handler: async (ctx, args) => {
    // Planning takes a while. A plan for an intention that was edited, deleted, or whose owner left is not kept.
    const intention = await ctx.db.get(args.intentionId);
    if (!intention || intention.revision !== args.revision || !isMember(await ctx.db.get(intention.userId))) throw new ConvexError("This intention changed or was deleted");
    return ctx.db.insert("solutionPlans", { ...args, promptVersion: PROMPT_VERSION, createdAt: Date.now() });
  },
});
