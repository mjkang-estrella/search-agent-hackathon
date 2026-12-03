// What a member's agent reads and changes through the connector, beyond saving memories.
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { conversationList } from "./chat";
import { markSeen, unseenCount } from "./delivery";
import { visibleProposals } from "./matchmaker";
import { CHANGE_SIGNAL, requireMemberId, signalProactiveness } from "./members";
import { levelOf } from "../lib/proactiveness";

function appUrl(path: string): string {
  return `${process.env.APP_URL ?? ""}${path}`;
}

export const waitingCount = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => unseenCount(ctx, userId),
});

/** Everything the agent should tell the member about. Reading it marks the updates as picked up. */
export const takeUpdates = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    await requireMemberId(ctx, userId);
    const fresh = await ctx.db.query("updates").withIndex("by_user_seen_at", (q) => q.eq("userId", userId).eq("seenAt", null)).take(100);
    const proposals = await visibleProposals(ctx, userId);
    const freshConnections = new Set(fresh.filter((u) => u.kind === "connected").map((u) => u.proposalId));
    const chats = await conversationList(ctx, userId);
    const user = await ctx.db.get(userId);
    const level = levelOf(user?.proactiveness);
    await markSeen(ctx, userId);
    return {
      proposalsWaitingForAnswer: proposals.filter((p) => p.yourTurn).map((p) => ({
        proposalId: p._id,
        forTheUsersIntention: p.card.yourTitle,
        headline: p.card.headline,
        whyItFits: p.card.why,
        theOtherPerson: { workingOn: p.card.theirTitle, aim: p.card.theirAim, needs: p.card.theirNeed, offers: p.card.theirOffers, timing: p.card.theirTiming },
        noteFromTheirAgent: p.card.note,
        answerBy: p.answerBy ? new Date(p.answerBy).toISOString() : null,
      })),
      newConnections: proposals.filter((p) => p.state === "connected" && freshConnections.has(p._id)).map((p) => ({
        with: p.other?.name ?? "A member",
        about: p.card.yourTitle,
        chat: p.conversationId ? appUrl(`/chat/${p.conversationId}`) : null,
      })),
      unreadChats: chats.filter((c) => c.unread > 0).map((c) => ({ with: c.other.name, unread: c.unread, chat: appUrl(`/chat/${c._id}`) })),
      proactiveness: { setting: level.name, meaning: level.description },
      howToAnswer:
        "Describe each waiting proposal to the user without guessing who the other person is. Ask whether they want the introduction, then call respond_to_proposal with their answer. Chat happens on the Relay site at the links above.",
    };
  },
});

export const adjustProactiveness = internalMutation({
  args: { userId: v.id("users"), change: v.union(v.literal("more"), v.literal("fewer"), v.literal("pause"), v.literal("resume")) },
  handler: async (ctx, { userId, change }) => {
    await requireMemberId(ctx, userId);
    await signalProactiveness(ctx, userId, CHANGE_SIGNAL[change]);
    const level = levelOf((await ctx.db.get(userId))?.proactiveness);
    return { name: level.name, description: level.description };
  },
});
