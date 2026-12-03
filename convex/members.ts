// Who may use Relay: members who redeemed an invite. Also invites, the admin's member list, and matching settings.
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { applySignal, levelOf, LEVELS, type Signal } from "../lib/proactiveness";
import { newToken, sha256Hex } from "./secrets";

const NOT_SIGNED_IN = "Sign in to use Relay";
const NOT_A_MEMBER = "Relay is invite-only. Open your invite link to join.";

export function isMember(user: Doc<"users"> | null): boolean {
  return !!user && user.joinedAt !== undefined && user.removedAt === undefined;
}

export async function viewerDoc(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const userId = await getAuthUserId(ctx);
  return userId ? await ctx.db.get(userId) : null;
}

export async function requireMember(ctx: QueryCtx): Promise<Doc<"users">> {
  const user = await viewerDoc(ctx);
  if (!user) throw new ConvexError(NOT_SIGNED_IN);
  if (!isMember(user)) throw new ConvexError(NOT_A_MEMBER);
  return user;
}

/** The emails that may act as admins, from RELAY_ADMIN_EMAILS. */
export function adminEmails(): string[] {
  return (process.env.RELAY_ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

/** An admin is a member whose email is on the list right now. Taking an email off the list ends their access at once. */
export function isAdmin(user: Doc<"users"> | null): boolean {
  return isMember(user) && user?.role === "admin" && !!user.email && adminEmails().includes(user.email);
}

export async function requireAdmin(ctx: QueryCtx): Promise<Doc<"users">> {
  const user = await requireMember(ctx);
  if (!isAdmin(user)) throw new ConvexError("Only an admin can do this");
  return user;
}

/** The same check for actions, which have no database access of their own. */
export async function requireMemberInAction(ctx: ActionCtx): Promise<Id<"users">> {
  // getAuthUserId accepts an action ctx at runtime; its type only lists the query ctx.
  const userId = await getAuthUserId(ctx as unknown as QueryCtx);
  if (!userId) throw new ConvexError(NOT_SIGNED_IN);
  if (!(await ctx.runQuery(internal.members.isActive, { userId }))) throw new ConvexError(NOT_A_MEMBER);
  return userId;
}

export const isActive = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => isMember(await ctx.db.get(userId)),
});

/** Who is looking at the page. Null when signed out. */
export const viewer = query({
  args: {},
  handler: async (ctx) => {
    const user = await viewerDoc(ctx);
    if (!user) return null;
    const level = levelOf(user.proactiveness);
    return {
      _id: user._id,
      name: user.name ?? null,
      email: user.email ?? null,
      image: user.image ?? null,
      member: isMember(user),
      admin: isAdmin(user),
      proactiveness: { level: level.level, name: level.name, description: level.description },
    };
  },
});

export const proactivenessLevels = query({
  args: {},
  handler: async () => LEVELS.map((l) => ({ level: l.level, name: l.name, description: l.description })),
});

// ---------- Invites ----------

function inviteUrl(token: string): string {
  return `${process.env.APP_URL ?? ""}/join/${token}`;
}

/** Why an invite cannot be used right now, or null when it can. */
function inviteProblem(invite: Doc<"invites"> | null, now: number): string | null {
  if (!invite) return "This invite link is not valid";
  if (invite.revokedAt !== null) return "This invite link was turned off";
  if (invite.expiresAt !== null && invite.expiresAt < now) return "This invite link has expired";
  if (invite.uses >= invite.maxUses) return "This invite link has been used up";
  return null;
}

async function inviteForToken(ctx: QueryCtx, token: string): Promise<Doc<"invites"> | null> {
  const tokenHash = await sha256Hex(token);
  return await ctx.db.query("invites").withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash)).first();
}

/** Makes an invite link. The link is shown once: Relay keeps only its hash. */
export const createInvite = mutation({
  args: { label: v.string(), maxUses: v.number(), expiresInDays: v.union(v.number(), v.null()) },
  returns: v.string(),
  handler: async (ctx, { label, maxUses, expiresInDays }) => {
    const admin = await requireAdmin(ctx);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) throw new ConvexError("An invite can be used 1 to 1,000 times");
    const token = newToken("inv_");
    const now = Date.now();
    await ctx.db.insert("invites", {
      tokenHash: await sha256Hex(token),
      label: label.trim().slice(0, 80) || "Invite",
      createdBy: admin._id,
      maxUses,
      uses: 0,
      expiresAt: expiresInDays === null ? null : now + expiresInDays * 24 * 60 * 60 * 1000,
      revokedAt: null,
      createdAt: now,
    });
    return inviteUrl(token);
  },
});

export const listInvites = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await ctx.db.query("invites").order("desc").take(100);
    return rows.map((i) => ({ _id: i._id, label: i.label, uses: i.uses, maxUses: i.maxUses, expiresAt: i.expiresAt, revokedAt: i.revokedAt, createdAt: i.createdAt }));
  },
});

export const revokeInvite = mutation({
  args: { inviteId: v.id("invites") },
  handler: async (ctx, { inviteId }) => {
    await requireAdmin(ctx);
    await ctx.db.patch(inviteId, { revokedAt: Date.now() });
  },
});

/** Tells the join page whether a link still works, before the visitor signs in. */
export const checkInvite = query({
  args: { token: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { token }) => {
    return inviteProblem(await inviteForToken(ctx, token), Date.now());
  },
});

/** Makes the signed-in user a member. */
export const redeemInvite = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, { token }) => {
    const user = await viewerDoc(ctx);
    if (!user) throw new ConvexError(NOT_SIGNED_IN);
    if (isMember(user)) return null;
    if (user.removedAt !== undefined) throw new ConvexError("This account was removed from Relay");
    const invite = await inviteForToken(ctx, token);
    const problem = inviteProblem(invite, Date.now());
    if (problem) throw new ConvexError(problem);
    await ctx.db.patch(invite!._id, { uses: invite!.uses + 1 });
    await ctx.db.patch(user._id, { role: "member", joinedAt: Date.now(), inviteId: invite!._id });
    return null;
  },
});

// ---------- Admin: members ----------

export const listMembers = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await ctx.db.query("users").withIndex("by_joined", (q) => q.gt("joinedAt", 0)).order("desc").take(500);
    return rows.map((u) => ({ _id: u._id, name: u.name ?? null, email: u.email ?? null, role: isAdmin(u) ? "admin" as const : "member" as const, joinedAt: u.joinedAt!, removed: u.banned === true }));
  },
});

/** Removes a member. They are signed out, their intentions leave matching, and their open proposals are withdrawn. */
export const removeMember = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const admin = await requireAdmin(ctx);
    if (userId === admin._id) throw new ConvexError("An admin cannot remove their own account here");
    const user = await ctx.db.get(userId);
    if (!user || user.banned) return;
    // A member who already left is marked too, so deleting the account later cannot undo the removal.
    await ctx.db.patch(userId, { removedAt: user.removedAt ?? Date.now(), banned: true });
    await ctx.scheduler.runAfter(0, internal.account.leaveMatching, { userId });
    const sessions = await ctx.runQuery(components.auth.public.listSessions, { userId });
    if (sessions.length) await ctx.runMutation(components.auth.public.revokeSessions, { sessionIds: sessions.map((s) => s.sessionId) });
  },
});

/** For work done on a member's behalf without a session, such as a connector call: the account may have ended since the key was checked. */
export async function requireMemberId(ctx: QueryCtx, userId: Id<"users">): Promise<void> {
  if (!isMember(await ctx.db.get(userId))) throw new ConvexError("This account is no longer on Relay");
}

// ---------- Matching settings ----------

export async function signalProactiveness(ctx: MutationCtx, userId: Id<"users">, signal: Signal): Promise<void> {
  const user = await ctx.db.get(userId);
  if (!user || !isMember(user)) return; // nothing is written to the row of an account that is gone
  const next = applySignal(user.proactiveness, signal);
  if (next.level !== user.proactiveness?.level || next.streak !== user.proactiveness?.streak) {
    await ctx.db.patch(userId, { proactiveness: next });
  }
  // More room, or a member who came back, may release matches that were held for them.
  if (next.level > (user.proactiveness?.level ?? next.level) || signal === "resumed" || signal === "asked_more") {
    await ctx.scheduler.runAfter(0, internal.matchmaker.releaseHeld, { userId });
  }
}

/** The member asks for more or fewer proposals, or pauses them. */
export const adjustProactiveness = mutation({
  args: { change: v.union(v.literal("more"), v.literal("fewer"), v.literal("pause"), v.literal("resume")) },
  handler: async (ctx, { change }) => {
    const user = await requireMember(ctx);
    await signalProactiveness(ctx, user._id, CHANGE_SIGNAL[change]);
  },
});

export const CHANGE_SIGNAL = { more: "asked_more", fewer: "asked_fewer", pause: "paused", resume: "resumed" } as const satisfies Record<string, Signal>;
