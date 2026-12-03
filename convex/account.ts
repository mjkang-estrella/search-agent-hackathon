// Deleting a memory, leaving matching, and deleting an account. Deletion reaches Supermemory as well as Convex.
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action, internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { withdrawForIntention, withdrawForMember } from "./matchmaker";
import { removeFacets } from "./matching";
import { requireMemberInAction } from "./members";
import { forgetMember, forgetMemory } from "./supermemory";

/** Rows deleted per step. A run's sources hold whole pages, so steps stay small. */
const STEP = 40;
const RUN_TABLES = ["runEvents", "hypotheses", "sources", "people", "opportunities", "options"] as const;

/** Deletes one candidate row with the private note and the options written about it. */
async function eraseCandidate(ctx: MutationCtx, c: Doc<"candidates">): Promise<void> {
  for (const p of await ctx.db.query("counterpartPrivate").withIndex("by_candidate", (q) => q.eq("candidateId", c._id)).collect()) await ctx.db.delete(p._id);
  for (const o of await ctx.db.query("options").withIndex("by_run", (q) => q.eq("runId", c.runId)).collect()) {
    if (o.candidateId === c._id) await ctx.db.delete(o._id);
  }
  await ctx.db.delete(c._id);
}

/** Deletes part of a run. Returns true once nothing is left. */
async function eraseRun(ctx: MutationCtx, run: Doc<"runs">): Promise<boolean> {
  for (const table of RUN_TABLES) {
    const rows = await ctx.db.query(table).withIndex("by_run", (q) => q.eq("runId", run._id)).take(STEP);
    for (const r of rows) await ctx.db.delete(r._id);
    if (rows.length) return false;
  }
  const candidates = await ctx.db.query("candidates").withIndex("by_run", (q) => q.eq("runId", run._id)).take(STEP);
  for (const c of candidates) await eraseCandidate(ctx, c);
  if (candidates.length) return false;
  await ctx.db.delete(run._id);
  return true;
}

/** Deletes part of an intention and everything found for it. Returns true once nothing is left. */
async function eraseIntention(ctx: MutationCtx, intention: Doc<"intentions">): Promise<boolean> {
  const run = await ctx.db.query("runs").withIndex("by_intention_revision", (q) => q.eq("intentionId", intention._id)).first();
  if (run) {
    await eraseRun(ctx, run);
    return false;
  }
  await withdrawForIntention(ctx, intention);
  await removeFacets(ctx, intention._id);
  for (const table of ["solutionPlans", "searchBriefs"] as const) {
    for (const r of await ctx.db.query(table).withIndex("by_intention_revision", (q) => q.eq("intentionId", intention._id)).collect()) await ctx.db.delete(r._id);
  }
  await ctx.db.delete(intention._id);
  return true;
}

// ---------- One memory ----------

export const eraseMemoryStep = internalMutation({
  args: { memoryId: v.id("memories") },
  returns: v.boolean(),
  handler: async (ctx, { memoryId }) => {
    const intention = await ctx.db.query("intentions").withIndex("by_memory", (q) => q.eq("memoryId", memoryId)).first();
    if (intention) {
      await eraseIntention(ctx, intention);
      return false;
    }
    if (await ctx.db.get(memoryId)) await ctx.db.delete(memoryId);
    return true;
  },
});

/** Deletes a memory from Supermemory, with its intentions and everything Relay found for them. */
export const deleteMemory = action({
  args: { memoryId: v.id("memories") },
  handler: async (ctx, { memoryId }): Promise<void> => {
    const userId = await requireMemberInAction(ctx);
    const memory: Doc<"memories"> | null = await ctx.runQuery(internal.intentions.memoryForOwner, { userId, memoryId });
    if (!memory) throw new ConvexError("Memory not found");
    if (memory.supermemoryId) await forgetMemory(userId, memory.supermemoryId);
    while (!(await ctx.runMutation(internal.account.eraseMemoryStep, { memoryId }))) {}
  },
});

// ---------- Leaving ----------

/** Takes a member out of matching: no facets, no open proposals, no agent access. */
export const leaveMatching = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    await withdrawForMember(ctx, userId);
    for (const table of ["agentKeys", "agentWebhooks", "wakes"] as const) {
      for (const r of await ctx.db.query(table).withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(r._id);
    }
    const facets = await ctx.db.query("facets").withIndex("by_user", (q) => q.eq("userId", userId)).take(200);
    for (const f of facets) await ctx.db.delete(f._id);
    if (facets.length === 200) await ctx.scheduler.runAfter(0, internal.account.leaveMatching, { userId });
  },
});

export const eraseAccountStep = internalMutation({
  args: { userId: v.id("users") },
  returns: v.boolean(),
  handler: async (ctx, { userId }) => {
    const intention = await ctx.db.query("intentions").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (intention) {
      await eraseIntention(ctx, intention);
      return false;
    }
    const memories = await ctx.db.query("memories").withIndex("by_user_created_at", (q) => q.eq("userId", userId)).take(STEP);
    for (const m of memories) await ctx.db.delete(m._id);
    if (memories.length) return false;

    // What other members' searches hold about this member: a copy of their card, their agent's note, and the options built on both.
    const found = await ctx.db.query("candidates").withIndex("by_user", (q) => q.eq("userId", userId)).take(STEP);
    for (const c of found) await eraseCandidate(ctx, c);
    if (found.length) return false;
    for (const index of ["by_a", "by_b"] as const) {
      const field = index === "by_a" ? "a" : "b";
      const held = await ctx.db.query("heldMatches").withIndex(index, (q) => q.eq(field, userId)).take(STEP * 5);
      for (const h of held) await ctx.db.delete(h._id);
      if (held.length) return false;
    }

    // Conversations go with the account, for both members.
    const seat = await ctx.db.query("conversationMembers").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (seat) {
      const messages = await ctx.db.query("messages").withIndex("by_conversation_created_at", (q) => q.eq("conversationId", seat.conversationId)).take(STEP * 5);
      for (const m of messages) await ctx.db.delete(m._id);
      if (messages.length) return false;
      for (const other of await ctx.db.query("conversationMembers").withIndex("by_conversation_user", (q) => q.eq("conversationId", seat.conversationId)).collect()) await ctx.db.delete(other._id);
      if (await ctx.db.get(seat.conversationId)) await ctx.db.delete(seat.conversationId);
      return false;
    }
    for (const index of ["by_first_state", "by_second_state"] as const) {
      const field = index === "by_first_state" ? "firstId" : "secondId";
      const proposals = await ctx.db.query("proposals").withIndex(index, (q) => q.eq(field, userId)).take(STEP);
      for (const p of proposals) {
        // What either member's agent was told about this proposal can name the member who is leaving.
        for (const u of await ctx.db.query("updates").withIndex("by_proposal", (q) => q.eq("proposalId", p._id)).collect()) await ctx.db.delete(u._id);
        if (p.conversationId) {
          const conversationId = p.conversationId;
          for (const u of await ctx.db.query("updates").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).collect()) await ctx.db.delete(u._id);
        }
        await ctx.db.delete(p._id);
      }
      if (proposals.length) return false;
    }
    const updates = await ctx.db.query("updates").withIndex("by_user_seen_at", (q) => q.eq("userId", userId)).take(STEP * 5);
    for (const u of updates) await ctx.db.delete(u._id);
    if (updates.length) return false;
    for (const b of await ctx.db.query("blocks").withIndex("by_blocker", (q) => q.eq("blockerId", userId)).collect()) await ctx.db.delete(b._id);
    for (const b of await ctx.db.query("blocks").withIndex("by_blocked", (q) => q.eq("blockedId", userId)).collect()) await ctx.db.delete(b._id);
    for (const r of await ctx.db.query("reports").withIndex("by_reporter", (q) => q.eq("reporterId", userId)).collect()) await ctx.db.delete(r._id);
    for (const r of await ctx.db.query("reports").withIndex("by_reported", (q) => q.eq("reportedId", userId)).collect()) await ctx.db.delete(r._id);
    // leaveMatching removes these too. Doing it here means deletion does not depend on that job having run.
    for (const table of ["agentKeys", "agentWebhooks", "wakes"] as const) {
      for (const r of await ctx.db.query(table).withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(r._id);
    }

    // The sign-in provider still maps to this row, so the row stays, empty. Signing in again needs a new invite.
    // An account an admin removed stays removed.
    const user = await ctx.db.get(userId);
    await ctx.db.replace(userId, user?.banned ? { removedAt: user.removedAt ?? Date.now(), banned: true } : {});
    const sessions = await ctx.runQuery(components.auth.public.listSessions, { userId });
    if (sessions.length) await ctx.runMutation(components.auth.public.revokeSessions, { sessionIds: sessions.map((s) => s.sessionId) });
    return true;
  },
});

/**
 * Deletes the caller's account: their memories in Supermemory, and every row Relay holds about them.
 * Anyone signed in may call it, including a removed member and a member whose earlier attempt failed partway,
 * so a deletion can always be finished.
 */
export const deleteAccount = action({
  args: {},
  handler: async (ctx): Promise<void> => {
    // getAuthUserId accepts an action ctx at runtime; its type only lists the query ctx.
    const signedIn = await getAuthUserId(ctx as unknown as QueryCtx);
    if (!signedIn) throw new ConvexError("Sign in to use Relay");
    // The memory store goes first. If it fails here, nothing has changed and the member can try again from Settings.
    await forgetMember(signedIn);
    const userId: Id<"users"> = await ctx.runMutation(internal.account.beginEraseFor, { userId: signedIn });
    // From here no save is accepted. A second pass removes a memory that was written between the two steps.
    await forgetMember(userId);
    while (!(await ctx.runMutation(internal.account.eraseAccountStep, { userId }))) {}
  },
});

/** In one transaction the member is out of matching, before the slower deletion starts. */
export const beginEraseFor = internalMutation({
  args: { userId: v.id("users") },
  returns: v.id("users"),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) throw new ConvexError("Account not found");
    // Someone who never joined, or whose account is already empty, has nothing to mark.
    if (user.joinedAt !== undefined && user.removedAt === undefined) await ctx.db.patch(userId, { removedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.account.leaveMatching, { userId });
    return userId;
  },
});
