// The matchmaker. No person approves a pair: when a run ends, members who passed both checks become proposals.
// One member hears first. The other hears only if the first says yes, and names are shared only after both do.
//   first_pending -> second_pending -> connected
//   either pending state -> declined | expired | withdrawn
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { markSeen, notify } from "./delivery";
import { hideIdentifiers, identifyingTerms, isOpen } from "./matching";
import { isMember, requireMember, requireMemberId, signalProactiveness, viewerDoc } from "./members";
import { pairKey } from "./secrets";
import { vDeclineReason, type BlindCard } from "./validators";
import { allowsProposal, type Signal } from "../lib/proactiveness";
import { FIT_ORDER } from "../lib/rules";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a member has to answer before the proposal lapses. */
export const ANSWER_WINDOW_MS = 7 * DAY_MS;
const HELD_FOR_MS = 30 * DAY_MS;

type DeclineReason = typeof vDeclineReason.type;
const PENDING = ["first_pending", "second_pending"] as const;

/** Proposals waiting for this member's own answer. */
async function awaitingAnswer(ctx: QueryCtx, userId: Id<"users">): Promise<number> {
  const [asFirst, asSecond] = await Promise.all([
    ctx.db.query("proposals").withIndex("by_first_state", (q) => q.eq("firstId", userId).eq("state", "first_pending")).take(50),
    ctx.db.query("proposals").withIndex("by_second_state", (q) => q.eq("secondId", userId).eq("state", "second_pending")).take(50),
  ]);
  return asFirst.length + asSecond.length;
}

/**
 * Proposals that take up one of this member's places: those waiting for their answer, and those where they
 * go second and the first member has not answered yet. Counting the second kind keeps a member's limit
 * when several first members accept at once.
 */
async function placesTaken(ctx: QueryCtx, userId: Id<"users">): Promise<number> {
  const reserved = await ctx.db.query("proposals").withIndex("by_second_state", (q) => q.eq("secondId", userId).eq("state", "first_pending")).take(50);
  return (await awaitingAnswer(ctx, userId)) + reserved.length;
}

type Outcome = "proposed" | "held" | "skipped";

/**
 * Decides what to do with one member option from a finished run: propose it, hold it until a member has room,
 * or skip it for good. Safe to call again for the same option.
 */
async function consider(ctx: MutationCtx, optionId: Id<"options">): Promise<Outcome> {
  const option = await ctx.db.get(optionId);
  if (!option || option.excluded || !option.candidateId || option.fitCategory === "not_a_fit") return "skipped";
  const [run, candidate] = await Promise.all([ctx.db.get(option.runId), ctx.db.get(option.candidateId)]);
  // Only a member whose own agent checked the pair is proposed. needs_input stays a possible fit.
  if (!run || !candidate || !candidate.counterpart || candidate.counterpart.outcome === "decline") return "skipped";
  const [mine, theirs] = await Promise.all([ctx.db.get(run.intentionId), ctx.db.get(candidate.intentionId)]);
  if (!mine || !theirs || mine.revision !== run.revision || mine.userId === theirs.userId) return "skipped";
  // Both agents checked a specific revision of the other member's card. An edit since then voids the checks.
  if (candidate.intentionRevision !== undefined && candidate.intentionRevision !== theirs.revision) return "skipped";
  const [owner, other] = await Promise.all([ctx.db.get(mine.userId), ctx.db.get(theirs.userId)]);
  // A paused member is not skipped: the match is held for them below, until they resume.
  if (!isOpen(mine, owner) || !isOpen(theirs, other)) return "skipped";

  const key = pairKey(mine.userId, theirs.userId);
  if (await ctx.db.query("blocks").withIndex("by_pair", (q) => q.eq("pairKey", key)).first()) return "skipped";
  const earlier = await ctx.db.query("proposals").withIndex("by_pair", (q) => q.eq("pairKey", key)).collect();
  // A pair is asked once. Only a proposal that lapsed or was withdrawn leaves room for a different pair of intentions.
  const settled = earlier.some((p) => p.state !== "expired" && p.state !== "withdrawn");
  const sameIntentions = earlier.some((p) => [p.firstIntentionId, p.secondIntentionId].includes(mine._id) && [p.firstIntentionId, p.secondIntentionId].includes(theirs._id));
  if (settled || sameIntentions) return "skipped";

  // The member with the need hears first. The helper is asked only after that member says yes.
  const ownerFirst = !(mine.kind === "offer" && theirs.kind === "need");
  const [first, second] = ownerFirst ? [owner!, other!] : [other!, owner!];
  const fit = option.fitCategory;
  const waitingOn: Id<"users">[] = [];
  if (!allowsProposal(first.proactiveness, fit, await placesTaken(ctx, first._id))) waitingOn.push(first._id);
  if (!allowsProposal(second.proactiveness, fit, await placesTaken(ctx, second._id))) waitingOn.push(second._id);
  const held = await ctx.db.query("heldMatches").withIndex("by_pair", (q) => q.eq("pairKey", key)).first();
  if (waitingOn.length) {
    if (held) await ctx.db.patch(held._id, { waitingOn, optionId, runId: run._id, candidateId: candidate._id, a: owner!._id, b: other!._id });
    else await ctx.db.insert("heldMatches", { pairKey: key, runId: run._id, candidateId: candidate._id, optionId, waitingOn, a: owner!._id, b: other!._id, createdAt: Date.now() });
    return "held";
  }
  if (held) await ctx.db.delete(held._id);

  // Each card describes one member to the other, so that member's identifiers are removed from it.
  // Text an agent wrote about the pair can echo either side, so both sets of terms apply to it.
  const ownerTerms = identifyingTerms(mine, owner);
  const otherTerms = identifyingTerms(theirs, other);
  const hideOwner = (t: string) => hideIdentifiers(t, ownerTerms);
  const hideOther = (t: string) => hideIdentifiers(t, otherTerms);
  const hideBoth = (t: string) => hideIdentifiers(t, ownerTerms, otherTerms);
  const privateNote = await ctx.db.query("counterpartPrivate").withIndex("by_candidate", (q) => q.eq("candidateId", candidate._id)).first();
  const forOwner: BlindCard = {
    headline: hideBoth(option.title),
    why: hideBoth(option.why),
    theirTitle: hideOther(theirs.card.title),
    theirAim: hideOther(theirs.card.aim),
    theirNeed: theirs.card.blocker === null ? null : hideOther(theirs.card.blocker),
    theirOffers: theirs.card.contributions.map(hideOther),
    theirTiming: theirs.card.timing === null ? null : hideOther(theirs.card.timing),
    yourTitle: mine.card.title,
    note: hideBoth(candidate.counterpart.sharedNote),
  };
  const forOther: BlindCard = {
    headline: hideOwner(mine.kind === "offer" ? `A member offers: ${mine.card.title}` : `A member is working on: ${mine.card.title}`),
    why: hideBoth(privateNote?.reasonForMember ?? `Their intention fits yours, "${theirs.card.title}".`),
    theirTitle: hideOwner(mine.card.title),
    theirAim: hideOwner(mine.card.aim),
    theirNeed: mine.card.blocker === null ? null : hideOwner(mine.card.blocker),
    theirOffers: mine.card.contributions.map(hideOwner),
    theirTiming: mine.card.timing === null ? null : hideOwner(mine.card.timing),
    yourTitle: theirs.card.title,
    note: null,
  };
  const now = Date.now();
  const proposalId = await ctx.db.insert("proposals", {
    pairKey: key,
    firstId: first._id,
    secondId: second._id,
    firstIntentionId: ownerFirst ? mine._id : theirs._id,
    secondIntentionId: ownerFirst ? theirs._id : mine._id,
    runId: run._id,
    candidateId: candidate._id,
    fit,
    forFirst: ownerFirst ? forOwner : forOther,
    forSecond: ownerFirst ? forOther : forOwner,
    state: "first_pending",
    secondAskedAt: null,
    declinedBy: null,
    declineReason: null,
    conversationId: null,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + ANSWER_WINDOW_MS,
  });
  const card = ownerFirst ? forOwner : forOther;
  await notify(ctx, first._id, { kind: "proposal", proposalId, summary: `New introduction proposal for "${card.yourTitle}": ${card.headline}` });
  return "proposed";
}

/** Called when a run completes. Considers its member options best first, one per other member. */
export const proposeFromRun = internalMutation({
  args: { runId: v.id("runs") },
  handler: async (ctx, { runId }) => {
    const options = (await ctx.db.query("options").withIndex("by_run", (q) => q.eq("runId", runId)).collect())
      .filter((o) => o.candidateId && !o.excluded)
      .sort((a, b) => FIT_ORDER[a.fitCategory] - FIT_ORDER[b.fitCategory] || a.rank - b.rank);
    const seen = new Set<Id<"candidates">>();
    for (const o of options) {
      if (seen.has(o.candidateId!)) continue;
      seen.add(o.candidateId!);
      await consider(ctx, o._id);
    }
  },
});

/** Looks again at matches held for a member, after they answered a proposal or asked for more. */
export const releaseHeld = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const [asA, asB] = await Promise.all([
      ctx.db.query("heldMatches").withIndex("by_a", (q) => q.eq("a", userId)).take(100),
      ctx.db.query("heldMatches").withIndex("by_b", (q) => q.eq("b", userId)).take(100),
    ]);
    const held = [...asA, ...asB].filter((h) => h.waitingOn.includes(userId)).sort((x, y) => x.createdAt - y.createdAt);
    for (const h of held) {
      if ((await consider(ctx, h.optionId)) === "skipped") await ctx.db.delete(h._id);
    }
  },
});

// ---------- Answers ----------

function roleOf(p: Doc<"proposals">, userId: Id<"users">): "first" | "second" | null {
  return p.firstId === userId ? "first" : p.secondId === userId ? "second" : null;
}

const DECLINE_SIGNAL: Record<DeclineReason, Signal> = {
  not_relevant: "declined",
  other: "declined",
  too_many: "declined_too_many",
  bad_timing: "declined_bad_timing",
};

/** One member's yes or no. The site and the member's agent both end up here. */
export async function answerProposal(
  ctx: MutationCtx,
  userId: Id<"users">,
  proposalId: Id<"proposals">,
  answer: "accept" | "decline",
  reason: DeclineReason | null,
): Promise<{ state: Doc<"proposals">["state"]; conversationId: Id<"conversations"> | null }> {
  const p = await ctx.db.get(proposalId);
  const role = p ? roleOf(p, userId) : null;
  if (!p || !role) throw new ConvexError("Proposal not found");
  if (p.state !== `${role}_pending`) {
    // The second member must not learn anything about a proposal that has not reached them.
    if (role === "second" && p.state === "first_pending") throw new ConvexError("Proposal not found");
    throw new ConvexError("This proposal is not waiting for your answer");
  }
  const now = Date.now();
  await markSeen(ctx, userId, { proposalId });
  // An answer can free a place for either member, so held matches are reconsidered for both.
  for (const id of [p.firstId, p.secondId]) await ctx.scheduler.runAfter(0, internal.matchmaker.releaseHeld, { userId: id });

  // The hourly sweep may not have reached this proposal yet. The deadline holds either way.
  if (p.expiresAt < now) {
    await ctx.db.patch(p._id, { state: "expired", updatedAt: now });
    await signalProactiveness(ctx, userId, "declined"); // a missed deadline counts the same as in the hourly sweep
    return { state: "expired", conversationId: null };
  }

  if (answer === "decline") {
    await ctx.db.patch(p._id, { state: "declined", declinedBy: userId, declineReason: reason ?? "other", updatedAt: now });
    await signalProactiveness(ctx, userId, DECLINE_SIGNAL[reason ?? "other"]);
    return { state: "declined", conversationId: null };
  }

  const [firstIntention, secondIntention] = await Promise.all([ctx.db.get(p.firstIntentionId), ctx.db.get(p.secondIntentionId)]);
  const [first, second] = await Promise.all([ctx.db.get(p.firstId), ctx.db.get(p.secondId)]);
  // A member may accept a proposal they already had while paused. Pausing stops new proposals only.
  let stillOpen = !!firstIntention && !!secondIntention && isOpen(firstIntention, first) && isOpen(secondIntention, second);
  // The second member is asked only if their setting still allows this proposal now.
  if (stillOpen && role === "first") stillOpen = allowsProposal(second!.proactiveness, p.fit, await awaitingAnswer(ctx, p.secondId));
  if (!stillOpen) {
    await ctx.db.patch(p._id, { state: "withdrawn", updatedAt: now });
    return { state: "withdrawn", conversationId: null };
  }
  await signalProactiveness(ctx, userId, "accepted");
  if (role === "first") {
    await ctx.db.patch(p._id, { state: "second_pending", secondAskedAt: now, updatedAt: now, expiresAt: now + ANSWER_WINDOW_MS });
    await notify(ctx, p.secondId, { kind: "proposal", proposalId: p._id, summary: `New introduction proposal for "${p.forSecond.yourTitle}": ${p.forSecond.headline}` });
    return { state: "second_pending", conversationId: null };
  }
  const conversationId = await ctx.db.insert("conversations", { proposalId: p._id, pairKey: p.pairKey, createdAt: now, lastMessageAt: null, closedBy: null });
  await ctx.db.insert("conversationMembers", { conversationId, userId: p.firstId, otherId: p.secondId, lastReadAt: now });
  await ctx.db.insert("conversationMembers", { conversationId, userId: p.secondId, otherId: p.firstId, lastReadAt: now });
  await ctx.db.patch(p._id, { state: "connected", conversationId, updatedAt: now });
  // Both said yes, so each now learns who the other is.
  await notify(ctx, p.firstId, { kind: "connected", proposalId: p._id, conversationId, summary: `${second!.name ?? "The other member"} accepted. You can now chat about "${p.forFirst.yourTitle}".` });
  await notify(ctx, p.secondId, { kind: "connected", proposalId: p._id, conversationId, summary: `You are connected with ${first!.name ?? "the other member"} about "${p.forSecond.yourTitle}".` });
  return { state: "connected", conversationId };
}

export const respond = mutation({
  args: { proposalId: v.id("proposals"), answer: v.union(v.literal("accept"), v.literal("decline")), reason: v.optional(vDeclineReason) },
  handler: async (ctx, { proposalId, answer, reason }) => {
    const member = await requireMember(ctx);
    return answerProposal(ctx, member._id, proposalId, answer, reason ?? null);
  },
});

export const respondForAgent = internalMutation({
  args: { userId: v.id("users"), proposalId: v.string(), answer: v.union(v.literal("accept"), v.literal("decline")), reason: v.union(vDeclineReason, v.null()) },
  handler: async (ctx, { userId, proposalId, answer, reason }) => {
    await requireMemberId(ctx, userId);
    const id = ctx.db.normalizeId("proposals", proposalId);
    if (!id) throw new ConvexError("Proposal not found");
    return answerProposal(ctx, userId, id, answer, reason);
  },
});

// ---------- Withdrawal and expiry ----------

async function pendingFor(ctx: QueryCtx, userId: Id<"users">): Promise<Doc<"proposals">[]> {
  const rows = await Promise.all(PENDING.flatMap((state) => [
    ctx.db.query("proposals").withIndex("by_first_state", (q) => q.eq("firstId", userId).eq("state", state)).collect(),
    ctx.db.query("proposals").withIndex("by_second_state", (q) => q.eq("secondId", userId).eq("state", state)).collect(),
  ]));
  return rows.flat();
}

async function withdraw(ctx: MutationCtx, p: Doc<"proposals">): Promise<void> {
  await ctx.db.patch(p._id, { state: "withdrawn", updatedAt: Date.now() });
  await markSeen(ctx, p.firstId, { proposalId: p._id });
  await markSeen(ctx, p.secondId, { proposalId: p._id });
  for (const id of [p.firstId, p.secondId]) await ctx.scheduler.runAfter(0, internal.matchmaker.releaseHeld, { userId: id });
}

/** An intention that was edited, hidden, or made private no longer supports its open proposals. */
export async function withdrawForIntention(ctx: MutationCtx, intention: Pick<Doc<"intentions">, "_id" | "userId">): Promise<void> {
  for (const p of await pendingFor(ctx, intention.userId)) {
    if (p.firstIntentionId === intention._id || p.secondIntentionId === intention._id) await withdraw(ctx, p);
  }
}

/** A member who left, was removed, or blocked someone. `otherId` limits it to proposals with that one member. */
export async function withdrawForMember(ctx: MutationCtx, userId: Id<"users">, otherId?: Id<"users">): Promise<void> {
  for (const p of await pendingFor(ctx, userId)) {
    if (!otherId || p.firstId === otherId || p.secondId === otherId) await withdraw(ctx, p);
  }
}

/** Hourly: proposals nobody answered lapse, and old held matches are dropped. */
export const expire = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const state of PENDING) {
      const due = await ctx.db.query("proposals").withIndex("by_state_expires_at", (q) => q.eq("state", state).lt("expiresAt", now)).take(100);
      for (const p of due) {
        const silent = state === "first_pending" ? p.firstId : p.secondId;
        await ctx.db.patch(p._id, { state: "expired", updatedAt: now });
        await markSeen(ctx, silent, { proposalId: p._id });
        // No answer counts like a quiet no: the member is seeing more than they act on.
        await signalProactiveness(ctx, silent, "declined");
        // The second member's place was reserved while the first decided, so both may have room now.
        for (const id of [p.firstId, p.secondId]) await ctx.scheduler.runAfter(0, internal.matchmaker.releaseHeld, { userId: id });
      }
      // More than one batch is due: carry on without waiting for the next hour.
      if (due.length === 100) await ctx.scheduler.runAfter(0, internal.matchmaker.expire, {});
    }
    const stale = await ctx.db.query("heldMatches").withIndex("by_created_at", (q) => q.lt("createdAt", now - HELD_FOR_MS)).take(200);
    for (const h of stale) await ctx.db.delete(h._id);
  },
});

// ---------- Views ----------

/** What one member may see of a proposal. The other member's name appears only once both accepted. */
export async function proposalView(ctx: QueryCtx, p: Doc<"proposals">, userId: Id<"users">) {
  const role = roleOf(p, userId)!;
  const other = p.state === "connected" ? await ctx.db.get(role === "first" ? p.secondId : p.firstId) : null;
  return {
    _id: p._id,
    state: p.state,
    yourTurn: p.state === `${role}_pending`,
    youDeclined: p.declinedBy === userId,
    fit: p.fit,
    card: role === "first" ? p.forFirst : p.forSecond,
    intentionId: role === "first" ? p.firstIntentionId : p.secondIntentionId,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    answerBy: p.state === `${role}_pending` ? p.expiresAt : null,
    conversationId: p.conversationId,
    other: other ? { name: other.name ?? "Member", image: other.image ?? null } : null,
  };
}

const CLOSED = ["declined", "expired", "withdrawn"] as const;

/**
 * The proposals this member may see, newest first. Each state is read on its own, so an old proposal that
 * still needs an answer is never pushed out by newer ones. The second member sees only proposals that reached them.
 */
export async function visibleProposals(ctx: QueryCtx, userId: Id<"users">) {
  const read = (state: Doc<"proposals">["state"], limit: number) => Promise.all([
    ctx.db.query("proposals").withIndex("by_first_state", (q) => q.eq("firstId", userId).eq("state", state)).order("desc").take(limit),
    ctx.db.query("proposals").withIndex("by_second_state", (q) => q.eq("secondId", userId).eq("state", state)).order("desc").take(limit),
  ]);
  const groups = await Promise.all([...PENDING.map((s) => read(s, 200)), read("connected", 50), ...CLOSED.map((s) => read(s, 20))]);
  const rows = groups.flatMap(([asFirst, asSecond]) => [...asFirst, ...asSecond.filter((p) => p.secondAskedAt !== null)]);
  return Promise.all(rows.sort((a, b) => b.updatedAt - a.updatedAt).map((p) => proposalView(ctx, p, userId)));
}

/**
 * A member option as the viewer may read it: the text of their blind card in place of what the search wrote
 * about the other member. The search's own title, summary, questions, and notes can carry that member's details.
 */
export function blindOption<T extends Pick<Doc<"options">, "title" | "why" | "summary" | "questions" | "nextStep" | "constraintResults" | "excludedReason">>(option: T, card: Doc<"proposals">["forFirst"]): T {
  return {
    ...option,
    title: card.headline,
    why: card.why,
    summary: card.note ?? "",
    questions: [],
    nextStep: "Answer the proposal in your inbox",
    constraintResults: option.constraintResults.map((r) => ({ ...r, evidence: "" })),
    excludedReason: null,
  };
}

/**
 * The live proposal that lets `viewerId` see another member's candidate card for one of their own intentions,
 * or null. Without one, a run shows that a member was found and nothing about them.
 */
export async function proposalForCandidate(
  ctx: QueryCtx,
  viewerId: Id<"users">,
  viewerIntentionId: Id<"intentions">,
  candidate: Pick<Doc<"candidates">, "userId" | "intentionId">,
): Promise<Doc<"proposals"> | null> {
  const key = pairKey(viewerId, candidate.userId);
  const rows = await ctx.db.query("proposals").withIndex("by_pair", (q) => q.eq("pairKey", key)).collect();
  return rows.find((p) => {
    const intentions = [p.firstIntentionId, p.secondIntentionId];
    if (!intentions.includes(viewerIntentionId) || !intentions.includes(candidate.intentionId)) return false;
    if (p.state !== "first_pending" && p.state !== "second_pending" && p.state !== "connected") return false;
    return p.firstId === viewerId || p.secondAskedAt !== null;
  }) ?? null;
}

export const inbox = query({
  args: {},
  handler: async (ctx) => {
    // The header reads this on every page, so someone who is not a member gets an empty inbox, not an error.
    const viewer = await viewerDoc(ctx);
    const all = viewer && isMember(viewer) ? await visibleProposals(ctx, viewer._id) : [];
    return {
      waiting: all.filter((p) => p.yourTurn),
      sent: all.filter((p) => !p.yourTurn && (p.state === "first_pending" || p.state === "second_pending")),
      connected: all.filter((p) => p.state === "connected"),
      closed: all.filter((p) => p.state === "declined" || p.state === "expired" || p.state === "withdrawn").slice(0, 20),
    };
  },
});
