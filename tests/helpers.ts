import { convexTest } from "convex-test";
import { defineSchema } from "convex/server";
import { mock } from "node:test";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import type { IntentionCard } from "../lib/contracts";

const modules = {
  "./account.ts": () => import("../convex/account"),
  "./agentAccess.ts": () => import("../convex/agentAccess"),
  "./agentView.ts": () => import("../convex/agentView"),
  "./board.ts": () => import("../convex/board"),
  "./chat.ts": () => import("../convex/chat"),
  "./delivery.ts": () => import("../convex/delivery"),
  "./discovery.ts": () => import("../convex/discovery"),
  "./http.ts": () => import("../convex/http"),
  "./ideas.ts": () => import("../convex/ideas"),
  "./intentions.ts": () => import("../convex/intentions"),
  "./matching.ts": () => import("../convex/matching"),
  "./matchmaker.ts": () => import("../convex/matchmaker"),
  "./members.ts": () => import("../convex/members"),
  "./_generated/api.ts": () => import("../convex/_generated/api"),
  "./_generated/server.ts": () => import("../convex/_generated/server"),
};

/**
 * A fresh backend. Timers are mocked so scheduled model calls and webhook wakes never run on their own;
 * a test runs the scheduled function it cares about by calling it.
 */
export function backend() {
  process.env.RELAY_ADMIN_EMAILS = "admin@example.com";
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const t = convexTest(schema, modules);
  // convex-test finds a component's root by its _generated directory, so the stand-in lists one.
  t.registerComponent("auth", defineSchema({}), { "./public.ts": () => import("./fakeAuth/public"), "./_generated/server.ts": () => import("./fakeAuth/public") });
  return t;
}

export type Backend = ReturnType<typeof backend>;

export function card(title: string, over: Partial<IntentionCard> = {}): IntentionCard {
  return {
    title, aim: `${title} aim`, blocker: null, contributions: [], timing: null, topics: [],
    hardConstraints: [], softConstraints: [], privateConstraints: [], ...over,
  };
}

export async function member(t: Backend, name: string, over: { level?: number; role?: "admin" | "member" } = {}): Promise<Id<"users">> {
  return t.run((ctx) => ctx.db.insert("users", {
    name, email: `${name.toLowerCase()}@example.com`, role: over.role ?? "member", joinedAt: 1,
    ...(over.level === undefined ? {} : { proactiveness: { level: over.level, streak: 0 } }),
  }));
}

export async function intention(
  t: Backend,
  userId: Id<"users">,
  title: string,
  over: { kind?: "need" | "offer"; audience?: "network" | "private"; status?: "approved" | "hidden"; card?: Partial<IntentionCard>; blockedTerms?: string[] } = {},
): Promise<Id<"intentions">> {
  return t.run((ctx) => ctx.db.insert("intentions", {
    userId, memoryId: null, status: over.status ?? "approved", audience: over.audience ?? "network", sensitive: null, revision: 1,
    card: card(title, over.card), evidence: [], questions: [], blockedTerms: over.blockedTerms ?? [], kind: over.kind ?? "need", inferred: false, basis: null,
    auto: { state: "started", error: null }, createdAt: 1, updatedAt: 1,
  }));
}

/**
 * A finished run for `mine` in which the other member's intention `theirs` passed both checks and was ranked.
 * This is the state the pipeline leaves behind just before the matchmaker runs.
 */
export async function matchedRun(
  t: Backend,
  mine: Id<"intentions">,
  theirs: Id<"intentions">,
  over: { fit?: "strong_fit" | "possible_fit"; outcome?: "compatible" | "needs_input" | "decline" | null } = {},
) {
  return t.run(async (ctx) => {
    const a = (await ctx.db.get(mine))!;
    const b = (await ctx.db.get(theirs))!;
    const planId = await ctx.db.insert("solutionPlans", {
      intentionId: mine, revision: 1, hypotheses: [], capabilities: [], proposedQueries: [], peopleQueries: [], rejectedQueries: [], model: "test", promptVersion: "test", createdAt: 1,
    });
    const briefId = await ctx.db.insert("searchBriefs", { intentionId: mine, revision: 1, planId, sharedTopics: [], initialQueries: [], allowExpansion: false, blockedTerms: [], approvedAt: 1 });
    const runId = await ctx.db.insert("runs", {
      userId: a.userId, intentionId: mine, revision: 1, briefId, stage: "complete", status: "succeeded",
      branches: { public: "succeeded", members: "succeeded" }, followUp: { status: "skipped", question: null, affects: null, reason: null },
      model: "test", embeddingModel: "test", promptVersion: "test", budget: { searchQueries: 0, fetchedPages: 0, modelCalls: 0 }, error: null, startedAt: 1, completedAt: 2,
    });
    const outcome = over.outcome === undefined ? "compatible" : over.outcome;
    const candidateId = await ctx.db.insert("candidates", {
      runId, intentionId: theirs, userId: b.userId, intentionRevision: b.revision, retrievedBy: ["aim"], similarity: 0.8,
      networkCard: { title: b.card.title, aim: b.card.aim, blocker: b.card.blocker, contributions: b.card.contributions, timing: b.card.timing, hardConstraints: [], softConstraints: [] },
      requesterCheck: { relevant: true, reasons: [], constraintResults: [] },
      counterpart: outcome ? { outcome, sharedNote: "Their agent says this fits.", questions: [] } : null,
      status: "checked", rejectionReason: null,
    });
    await ctx.db.insert("counterpartPrivate", { candidateId, reasonForMember: "They need exactly what you offer." });
    const optionId = await ctx.db.insert("options", {
      runId, kind: "member", title: "Work with a member who composes", why: "They offer what you need.", summary: "A fit.", fitCategory: over.fit ?? "strong_fit",
      constraintResults: [], questions: [], nextStep: "Wait for Relay.", candidateId, opportunityId: null,
      trace: { queries: [], sourceUrls: [], conditionLabels: [], inferredCapabilities: [] }, rank: 0, excluded: false, excludedReason: null,
    });
    return { runId, candidateId, optionId };
  });
}
