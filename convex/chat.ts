// Chat between two members after both accepted a proposal. Also blocking, reporting, and the admin's report queue.
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { markSeen, notify } from "./delivery";
import { withdrawForMember } from "./matchmaker";
import { requireAdmin, requireMember } from "./members";
import { pairKey } from "./secrets";

const MAX_MESSAGE_CHARS = 4000;
/** A person typing does not send more than this in a minute. It stops a script from flooding the other member. */
const MESSAGES_PER_MINUTE = 30;

async function membership(ctx: QueryCtx, conversationId: Id<"conversations">) {
  const member = await requireMember(ctx);
  const row = await ctx.db
    .query("conversationMembers")
    .withIndex("by_conversation_user", (q) => q.eq("conversationId", conversationId).eq("userId", member._id))
    .first();
  const conversation = row ? await ctx.db.get(conversationId) : null;
  if (!row || !conversation) throw new ConvexError("Conversation not found");
  return { member, row, conversation };
}

async function person(ctx: QueryCtx, userId: Id<"users">) {
  const u = await ctx.db.get(userId);
  return { name: u?.name ?? "Member", image: u?.image ?? null, left: !u || u.joinedAt === undefined || u.removedAt !== undefined };
}

async function unreadCount(ctx: QueryCtx, row: Doc<"conversationMembers">): Promise<number> {
  const newer = await ctx.db
    .query("messages")
    .withIndex("by_conversation_created_at", (q) => q.eq("conversationId", row.conversationId).gt("createdAt", row.lastReadAt))
    .take(50);
  return newer.filter((m) => m.senderId !== row.userId).length;
}

/** The member's conversations with unread counts, most recent first. */
export async function conversationList(ctx: QueryCtx, userId: Id<"users">) {
  const rows = await ctx.db.query("conversationMembers").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
  const out = await Promise.all(rows.map(async (row) => {
    const conversation = await ctx.db.get(row.conversationId);
    if (!conversation) return null;
    const proposal = await ctx.db.get(conversation.proposalId);
    const last = await ctx.db
      .query("messages")
      .withIndex("by_conversation_created_at", (q) => q.eq("conversationId", row.conversationId))
      .order("desc")
      .first();
    return {
      _id: conversation._id,
      other: await person(ctx, row.otherId),
      about: proposal ? (proposal.firstId === userId ? proposal.forFirst.yourTitle : proposal.forSecond.yourTitle) : null,
      lastMessage: last ? { text: last.text.slice(0, 140), mine: last.senderId === userId, at: last.createdAt } : null,
      unread: await unreadCount(ctx, row),
      closed: conversation.closedBy !== null,
      at: conversation.lastMessageAt ?? conversation.createdAt,
    };
  }));
  return out.filter((c) => c !== null).sort((a, b) => b.at - a.at);
}

export const listConversations = query({
  args: {},
  handler: async (ctx) => conversationList(ctx, (await requireMember(ctx))._id),
});

export const getConversation = query({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const { member, row, conversation } = await membership(ctx, conversationId);
    const proposal = await ctx.db.get(conversation.proposalId);
    const mine = proposal ? (proposal.firstId === member._id ? proposal.forFirst : proposal.forSecond) : null;
    return {
      _id: conversation._id,
      other: await person(ctx, row.otherId),
      // Why the two were introduced: each side's intention title and the reason Relay gave this member.
      context: mine && { yourTitle: mine.yourTitle, theirTitle: mine.theirTitle, why: mine.why },
      closed: conversation.closedBy !== null,
      closedByYou: conversation.closedBy === member._id,
    };
  },
});

export const listMessages = query({
  args: { conversationId: v.id("conversations"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { conversationId, paginationOpts }) => {
    const { member } = await membership(ctx, conversationId);
    const result = await ctx.db
      .query("messages")
      .withIndex("by_conversation_created_at", (q) => q.eq("conversationId", conversationId))
      .order("desc")
      .paginate(paginationOpts);
    return { ...result, page: result.page.map((m) => ({ _id: m._id, text: m.text, mine: m.senderId === member._id, createdAt: m.createdAt })) };
  },
});

export const sendMessage = mutation({
  args: { conversationId: v.id("conversations"), text: v.string() },
  handler: async (ctx, { conversationId, text }) => {
    const { member, row, conversation } = await membership(ctx, conversationId);
    if (conversation.closedBy !== null) throw new ConvexError("This conversation is closed");
    const body = text.trim();
    if (!body) throw new ConvexError("Write a message");
    if (body.length > MAX_MESSAGE_CHARS) throw new ConvexError(`A message is limited to ${MAX_MESSAGE_CHARS.toLocaleString("en-US")} characters`);
    const now = Date.now();
    const recent = await ctx.db
      .query("messages")
      .withIndex("by_sender_created_at", (q) => q.eq("senderId", member._id).gt("createdAt", now - 60_000))
      .take(MESSAGES_PER_MINUTE);
    if (recent.length >= MESSAGES_PER_MINUTE) throw new ConvexError("You are sending messages too fast. Wait a minute.");
    await ctx.db.insert("messages", { conversationId, senderId: member._id, text: body, createdAt: now });
    await ctx.db.patch(conversationId, { lastMessageAt: now });
    await ctx.db.patch(row._id, { lastReadAt: now });
    // One unseen update per conversation is enough to bring the other member's agent back.
    const waiting = await ctx.db.query("updates").withIndex("by_user_seen_at", (q) => q.eq("userId", row.otherId).eq("seenAt", null)).take(100);
    if (!waiting.some((u) => u.kind === "message" && u.conversationId === conversationId)) {
      await notify(ctx, row.otherId, { kind: "message", conversationId, summary: `New message from ${member.name ?? "a member"} in Relay` });
    }
  },
});

export const markRead = mutation({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const { member, row } = await membership(ctx, conversationId);
    await ctx.db.patch(row._id, { lastReadAt: Date.now() });
    await markSeen(ctx, member._id, { conversationId });
  },
});

async function block(ctx: MutationCtx, blockerId: Id<"users">, blockedId: Id<"users">, conversation: Doc<"conversations">): Promise<void> {
  const key = pairKey(blockerId, blockedId);
  if (!(await ctx.db.query("blocks").withIndex("by_pair", (q) => q.eq("pairKey", key)).first())) {
    await ctx.db.insert("blocks", { blockerId, blockedId, pairKey: key, createdAt: Date.now() });
  }
  if (conversation.closedBy === null) await ctx.db.patch(conversation._id, { closedBy: blockerId });
  await withdrawForMember(ctx, blockerId, blockedId);
}

/** Closes the conversation and keeps the two members from being matched again. */
export const blockMember = mutation({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, { conversationId }) => {
    const { member, row, conversation } = await membership(ctx, conversationId);
    await block(ctx, member._id, row.otherId, conversation);
  },
});

/** Reports the other member to the admin and blocks them. The admin can read this conversation to review it. */
export const reportMember = mutation({
  args: { conversationId: v.id("conversations"), reason: v.string() },
  handler: async (ctx, { conversationId, reason }) => {
    const { member, row, conversation } = await membership(ctx, conversationId);
    const text = reason.trim();
    if (text.length < 5) throw new ConvexError("Say briefly what happened");
    await ctx.db.insert("reports", {
      reporterId: member._id, reportedId: row.otherId, conversationId, reason: text.slice(0, 2000), createdAt: Date.now(), resolvedAt: null, resolvedBy: null,
    });
    await block(ctx, member._id, row.otherId, conversation);
  },
});

// ---------- Admin ----------

export const listReports = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const open = await ctx.db.query("reports").withIndex("by_resolved_at", (q) => q.eq("resolvedAt", null)).order("desc").take(50);
    return Promise.all(open.map(async (r) => {
      const [reporter, reported] = await Promise.all([ctx.db.get(r.reporterId), ctx.db.get(r.reportedId)]);
      const messages = await ctx.db
        .query("messages")
        .withIndex("by_conversation_created_at", (q) => q.eq("conversationId", r.conversationId))
        .order("desc")
        .take(30);
      return {
        _id: r._id,
        reason: r.reason,
        createdAt: r.createdAt,
        reporter: { name: reporter?.name ?? "Member", email: reporter?.email ?? null },
        reported: { _id: r.reportedId, name: reported?.name ?? "Member", email: reported?.email ?? null, removed: reported?.removedAt !== undefined },
        messages: messages.reverse().map((m) => ({ fromReported: m.senderId === r.reportedId, text: m.text, createdAt: m.createdAt })),
      };
    }));
  },
});

export const resolveReport = mutation({
  args: { reportId: v.id("reports") },
  handler: async (ctx, { reportId }) => {
    const admin = await requireAdmin(ctx);
    await ctx.db.patch(reportId, { resolvedAt: Date.now(), resolvedBy: admin._id });
  },
});
