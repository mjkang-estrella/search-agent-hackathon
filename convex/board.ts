// The member's own board: memories, the intentions found in them, and the public options for each.
// Other members appear here only as unnamed matches. Introductions live in convex/matchmaker.ts.
// Returns client-safe projections only: no other member's private constraints or identity, no page content.
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { blindOption, proposalForCandidate } from "./matchmaker";
import { isMember, viewerDoc } from "./members";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The ways forward for one run. A public page is always listed. Another member is listed only once a proposal
 * about them has reached the viewer, and then with the words of that proposal, so the board never says more
 * about a member than the matchmaker has already shared.
 */
async function waysFor(ctx: QueryCtx, run: Doc<"runs">) {
  const [options, candidates] = await Promise.all([
    ctx.db.query("options").withIndex("by_run", (q) => q.eq("runId", run._id)).collect(),
    ctx.db.query("candidates").withIndex("by_run", (q) => q.eq("runId", run._id)).collect(),
  ]);
  const listed = await Promise.all(options.filter((x) => !x.excluded).sort((a, b) => a.rank - b.rank).map(async (o) => {
    const cand = o.candidateId ? candidates.find((c) => c._id === o.candidateId) : undefined;
    const proposal = cand ? await proposalForCandidate(ctx, run.userId, run.intentionId, cand) : null;
    if (o.candidateId && !proposal) return null;
    const card = proposal ? (proposal.firstId === run.userId ? proposal.forFirst : proposal.forSecond) : null;
    // A member option is shown in the words of the blind card. What the search wrote about that member stays out.
    const shown = card ? blindOption(o, card) : o;
    const opp = o.opportunityId ? await ctx.db.get(o.opportunityId) : null;
    const source = opp ? await ctx.db.get(opp.sourceId) : null;
    const quote = opp?.conditions.find((c) => c.status === "confirmed" && c.quote)?.quote ?? null;
    return {
      _id: o._id,
      kind: o.kind,
      title: shown.title,
      why: shown.why,
      fit: o.fitCategory,
      nextStep: shown.nextStep,
      summary: shown.summary,
      questions: shown.questions.slice(0, 2),
      constraints: o.constraintResults.map((r) => ({ label: r.constraint.split(":")[0].trim(), result: r.result })),
      // An unnamed member, as their proposal describes them.
      member: cand && proposal && card
        ? { id: cand._id, proposalId: proposal._id, about: card.theirOffers.slice(0, 2).join(". ") || card.theirAim, wants: card.theirAim, agent: cand.counterpart?.outcome ?? null, note: card.note }
        : null,
      source: opp
        ? { title: opp.title, url: opp.url, host: hostOf(opp.url), read: opp.fetched, quote, provider: source?.fetch.provider ?? source?.hits[0]?.provider ?? null, route: opp.participationRoute }
        : null,
    };
  }));
  const ways = listed.filter((w) => w !== null);
  // Show each person once and each website once. The list is already in rank order, so the first one wins.
  const seen = new Set<string>();
  const unique = ways.filter((w) => {
    const key = w.member ? `member:${w.member.id}` : `site:${w.source?.host}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ways: unique, excluded: candidates.filter((c) => c.status === "rejected").length + options.filter((o) => o.excluded).length };
}

/** Where an intention's search stands, in one word for the board. */
function stateOf(it: Doc<"intentions">, run: Doc<"runs"> | null) {
  if (it.status !== "approved") return "off" as const;
  if (it.auto.state === "failed") return "failed" as const;
  if (!run || it.auto.state === "planning") return "planning" as const;
  if (run.status === "running") return "searching" as const;
  return run.status === "failed" ? ("failed" as const) : ("ready" as const);
}

async function loadBoard(ctx: QueryCtx, userId: Id<"users">, memoryId?: string) {
  // The id can come from the page URL, so a malformed one reads as "not found" instead of failing the query.
  const normalized = memoryId ? ctx.db.normalizeId("memories", memoryId) : null;
  const selected = normalized ? await ctx.db.get(normalized) : null;
  const memories = memoryId
    ? (selected?.userId === userId ? [selected] : [])
    : await ctx.db.query("memories").withIndex("by_user_created_at", (q) => q.eq("userId", userId)).order("desc").take(200);
  const intentionRow = async (it: Doc<"intentions">) => {
    const run = await ctx.db
      .query("runs")
      .withIndex("by_intention_revision", (q) => q.eq("intentionId", it._id).eq("revision", it.revision))
      .order("desc")
      .first();
    const result = run && run.status !== "running" ? await waysFor(ctx, run) : null;
    const people = run ? await ctx.db.query("people").withIndex("by_run", (q) => q.eq("runId", run._id)).take(200) : [];
    return {
      _id: it._id,
      title: it.card.title,
      kind: it.kind,
      inferred: it.inferred,
      basis: it.basis,
      aim: it.card.aim,
      need: it.card.blocker,
      offers: it.card.contributions,
      status: it.status,
      audience: it.audience,
      sensitive: it.sensitive,
      state: stateOf(it, run),
      error: it.auto.error ?? run?.error ?? null,
      run: run && {
        _id: run._id,
        stage: run.stage,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        queries: run.budget.searchQueries,
        pages: run.budget.fetchedPages,
        followUp: run.followUp.status,
        more: run.more ?? null,
      },
      ways: result?.ways ?? [],
      people: people.map((p) => ({
        _id: p._id, platform: p.platform, url: p.url, author: p.author, title: p.title,
        reason: p.reason ?? null, about: p.about ?? null, excerpt: p.excerpt ?? null,
        evidenceQuote: p.evidenceQuote ?? null, matchChecked: p.matchChecked ?? false,
        avatarUrl: p.avatarUrl ?? null, profileUrl: p.profileUrl ?? null, publishedAt: p.publishedAt,
      })),
      excluded: result?.excluded ?? 0,
    };
  };
  const out = await Promise.all(memories.map(async (m) => {
    const intentions = await ctx.db.query("intentions").withIndex("by_memory", (q) => q.eq("memoryId", m._id)).collect();
    return { _id: m._id as Id<"memories"> | null, title: m.title, source: m.source, createdAt: m.createdAt, intentions: await Promise.all(intentions.map(intentionRow)) };
  }));
  // Ideas Relay proposed from the member's profile belong to no single memory.
  if (!memoryId) {
    const ideas = await ctx.db.query("intentions").withIndex("by_user_memory", (q) => q.eq("userId", userId).eq("memoryId", null)).collect();
    if (ideas.length) out.push({ _id: null, title: "Ideas from Relay", source: "Relay", createdAt: Math.max(...ideas.map((i) => i.createdAt)), intentions: await Promise.all(ideas.map(intentionRow)) });
  }
  return { memories: out };
}

/** One memory with everything found for it, or the whole board when no memory is given. Null unless the caller is a member. */
export const get = query({
  args: { memoryId: v.optional(v.string()) },
  handler: async (ctx, { memoryId }) => {
    const viewer = await viewerDoc(ctx);
    if (!viewer || !isMember(viewer)) return null;
    return await loadBoard(ctx, viewer._id, memoryId);
  },
});

/**
 * One line per intention across all memories. The ways and public posts for a memory come from `get`
 * once that memory is open, so the whole board never crosses the wire on every search update.
 */
export const overview = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await viewerDoc(ctx);
    if (!viewer || !isMember(viewer)) return null;
    const memories = await ctx.db.query("memories").withIndex("by_user_created_at", (q) => q.eq("userId", viewer._id)).order("desc").take(200);
    const intentions = await ctx.db.query("intentions").withIndex("by_user", (q) => q.eq("userId", viewer._id)).order("desc").take(600);
    const known = new Set<Id<"memories">>(memories.map((m) => m._id));
    const rows = await Promise.all(intentions.filter((it) => it.memoryId === null || known.has(it.memoryId)).map(async (it) => {
      const run = await ctx.db
        .query("runs")
        .withIndex("by_intention_revision", (q) => q.eq("intentionId", it._id).eq("revision", it.revision))
        .order("desc")
        .first();
      // A count needs the options and posts of the run, not the pages behind them.
      const done = run && run.status !== "running";
      const options = done ? await ctx.db.query("options").withIndex("by_run", (q) => q.eq("runId", run._id)).collect() : [];
      const posts = run ? await ctx.db.query("people").withIndex("by_run", (q) => q.eq("runId", run._id)).take(200) : [];
      // Public options only, one per website, as the open memory lists them. A member match shows in the inbox once it is proposed.
      const sites = new Set<string>();
      for (const o of options) {
        if (o.excluded || o.candidateId) continue;
        const opp = o.opportunityId ? await ctx.db.get(o.opportunityId) : null;
        sites.add(opp ? hostOf(opp.url) : "undefined");
      }
      return {
        _id: it._id,
        memoryId: it.memoryId,
        title: it.card.title,
        kind: it.kind,
        inferred: it.inferred,
        audience: it.audience,
        status: it.status,
        state: stateOf(it, run),
        found: sites.size + posts.length,
      };
    }));
    const ideas = intentions.filter((it) => it.memoryId === null);
    return {
      memories: [
        ...memories.map((m) => ({ _id: m._id as Id<"memories"> | null, title: m.title, source: m.source, createdAt: m.createdAt })),
        ...(ideas.length ? [{ _id: null, title: "Ideas from Relay", source: "Relay" as string | null, createdAt: Math.max(...ideas.map((i) => i.createdAt)) }] : []),
      ],
      intentions: rows,
    };
  },
});

/** The memory picker: titles only. The text of a memory stays in Supermemory. */
export const listMemories = query({
  args: { search: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { search, paginationOpts }) => {
    const viewer = await viewerDoc(ctx);
    // A signed-out caller lists nothing, as during sign-in or sign-out. Throwing would break the page.
    if (!viewer || !isMember(viewer)) return { page: [], isDone: true, continueCursor: "" };
    const term = search.trim();
    const result = term
      ? await ctx.db.query("memories").withSearchIndex("search_title", (q) => q.search("title", term).eq("userId", viewer._id)).paginate(paginationOpts)
      : await ctx.db.query("memories").withIndex("by_user_created_at", (q) => q.eq("userId", viewer._id)).order("desc").paginate(paginationOpts);
    return { ...result, page: result.page.map((m) => ({ _id: m._id, title: m.title, source: m.source, createdAt: m.createdAt })) };
  },
});
