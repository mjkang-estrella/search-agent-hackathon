// Sign-in with Google or GitHub through Convex Auth v2.
// Signing in creates a user. A user becomes a member by redeeming an invite (convex/members.ts).
import { v } from "convex/values";
import { setupConvexAuth } from "@convex-dev/auth/server";
import { setupGithub, vGithubProfile } from "@convex-dev/auth/methods/github/server";
import { setupGoogle, vGoogleProfile } from "@convex-dev/auth/methods/google/server";
import { components, internal } from "./_generated/api";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { adminEmails } from "./members";

const auth = setupConvexAuth({ component: components.auth, sessionMaxLifetimeSeconds: 90 * 24 * 60 * 60 });
export const { signOut, refreshSession, isAuthenticated } = auth;

/** Origins a provider may send people back to, comma-separated, for example the production domain and localhost. */
const redirectOrigins = (process.env.AUTH_REDIRECT_ORIGINS ?? "http://localhost:3000")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const callbacks = { createUser: internal.auth.createUser, onSignIn: internal.auth.syncProfile };

export const { startSignInWithGoogle, completeSignInWithGoogle } = setupGoogle(auth, {
  component: components.authGoogle,
  allowedRedirectOrigins: redirectOrigins,
}).attachUserCallbacks(callbacks);

export const { startSignInWithGithub, completeSignInWithGithub } = setupGithub(auth, {
  component: components.authGithub,
  allowedRedirectOrigins: redirectOrigins,
}).attachUserCallbacks(callbacks);

const vMethod = v.union(
  v.object({ name: v.literal("google"), profile: vGoogleProfile }),
  v.object({ name: v.literal("github"), profile: vGithubProfile }),
);

type Method = typeof vMethod.type;

/** The profile fields Relay keeps. An email is kept only when the provider verified it. */
function profileOf(method: Method) {
  const p = method.profile;
  return {
    name: p.name ?? (method.name === "github" ? method.profile.login : undefined),
    email: p.emailVerified ? p.email?.toLowerCase() : undefined,
    image: method.name === "google" ? method.profile.picture : method.profile.avatarUrl,
  };
}

async function userWithEmail(ctx: MutationCtx, email: string | undefined): Promise<Id<"users"> | null> {
  if (!email) return null;
  return (await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).first())?._id ?? null;
}

/** A person who signs in with Google and later with GitHub under the same verified email is one user. */
export const createUser = internalMutation({
  args: { method: vMethod },
  returns: v.id("users"),
  handler: async (ctx, { method }) => (await userWithEmail(ctx, profileOf(method).email)) ?? (await ctx.db.insert("users", {})),
});

/** Keeps the name, email, and picture current on every sign-in, and makes the listed admins members. */
export const syncProfile = internalMutation({
  args: { method: vMethod, userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { method, userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) return null;
    const profile = profileOf(method);
    const email = profile.email ?? user.email;
    const admin = !!email && adminEmails().includes(email);
    await ctx.db.patch(userId, {
      name: profile.name ?? user.name,
      email,
      image: profile.image ?? user.image,
      // The list grants the admin role and takes it away. A former admin stays a member.
      ...(admin && !user.removedAt ? { role: "admin" as const, joinedAt: user.joinedAt ?? Date.now() } : user.role === "admin" ? { role: "member" as const } : {}),
    });
    return null;
  },
});
