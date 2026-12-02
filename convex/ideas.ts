// Ideas Relay proposes without being asked. Once a day it reads what Supermemory has learned about a member
// and suggests at most two intentions the member has not stated. They are searched and matched like any other.
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { modelTask } from "./agents";
import { isMember } from "./members";
import { memberProfile } from "./supermemory";
import { zIdeas } from "../lib/contracts";
import { levelOf } from "../lib/proactiveness";

const MEMBERS_PER_SWEEP = 200;
/** A profile with fewer facts than this says too little to build an idea on. */
const MIN_PROFILE_FACTS = 3;

/** Members who saved a memory since Relay last looked, and who have not paused proposals. */
export const due = internalQuery({
  args: {},
  handler: async (ctx): Promise<Id<"users">[]> => {
    const members = await ctx.db.query("users").withIndex("by_joined", (q) => q.gt("joinedAt", 0)).take(1000);
    const out: Id<"users">[] = [];
    for (const u of members) {
      if (out.length >= MEMBERS_PER_SWEEP) break;
      if (!isMember(u) || levelOf(u.proactiveness).level === 0) continue;
      const latest = await ctx.db.query("memories").withIndex("by_user_created_at", (q) => q.eq("userId", u._id)).order("desc").first();
      if (latest && latest.createdAt > (u.ideasAt ?? 0)) out.push(u._id);
    }
    return out;
  },
});

export const sweep = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const userIds: Id<"users">[] = await ctx.runQuery(internal.ideas.due, {});
    for (const [i, userId] of userIds.entries()) await ctx.scheduler.runAfter(i * 2000, internal.ideas.forMember, { userId });
  },
});

export const existingTitles = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) =>
    (await ctx.db.query("intentions").withIndex("by_user", (q) => q.eq("userId", userId)).order("desc").take(60)).map((i) => `${i.card.title}: ${i.card.aim}`),
});

export const markLooked = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    if (await ctx.db.get(userId)) await ctx.db.patch(userId, { ideasAt: Date.now() });
  },
});

export const forMember = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<void> => {
    if (!(await ctx.runQuery(internal.members.isActive, { userId }))) return;
    await ctx.runMutation(internal.ideas.markLooked, { userId });
    const profile = await memberProfile(userId);
    const facts = [...profile.static, ...profile.dynamic];
    if (facts.length < MIN_PROFILE_FACTS) return;
    const have: string[] = await ctx.runQuery(internal.ideas.existingTitles, { userId });
    const { value } = await modelTask(ctx, {
      key: "ideas",
      agent: "requester",
      schema: zIdeas,
      prompt: `Below is what a memory service has learned about one person, and the intentions they already have. Propose up to two new intentions that would help them and that they have not stated: an offer built on a skill or spare resource, or a need implied by several facts together. Return none when nothing clear stands out. Most days the answer is none.

Rules:
- An idea must rest on specific profile facts. Put them in basis.
- Do not repeat or rephrase an intention they already have.
- Set inferred to true.
- kind, title, aim, blocker, contributions, timing, topics, constraints, blockedTerms, and sensitive follow the same meaning as for any intention: topics are generic public phrases with no names or private details, privateConstraints hold personal details that must not be shown to other members, and sensitive names the category when the idea is about health, money trouble, a personal relationship, housing, travel dates, or where they are.

<profile>
${facts.slice(0, 40).map((f) => `- ${f}`).join("\n")}
</profile>

Intentions they already have:
${have.map((t) => `- ${t}`).join("\n") || "none"}`,
    });
    if (!value.ideas.length) return;
    await ctx.runMutation(internal.intentions.insertIdeas, {
      userId,
      drafts: value.ideas.map((d) => ({
        kind: d.kind,
        inferred: true,
        basis: d.basis,
        sensitive: d.sensitive,
        card: {
          title: d.title, aim: d.aim, blocker: d.blocker, contributions: d.contributions, timing: d.timing, topics: d.topics,
          hardConstraints: d.hardConstraints, softConstraints: d.softConstraints, privateConstraints: d.privateConstraints,
        },
        evidence: [],
        questions: [],
        blockedTerms: d.blockedTerms,
      })),
    });
  },
});
