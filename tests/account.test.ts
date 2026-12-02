import assert from "node:assert/strict";
import { test } from "node:test";
import { internal } from "../convex/_generated/api";
import { backend, intention, matchedRun, member } from "./helpers";

const TABLES = ["memories", "intentions", "facets", "solutionPlans", "searchBriefs", "runs", "candidates", "counterpartPrivate", "options", "proposals", "conversations", "conversationMembers", "messages", "updates", "agentKeys", "agentWebhooks"] as const;

test("deleting an account removes every row about the member and leaves other members' data alone", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  const need = await intention(t, ada, "Turn a poem into a song");
  const offer = await intention(t, ben, "Compose for lyricists", { kind: "offer" });
  const { runId } = await matchedRun(t, need, offer);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const proposal = (await t.run((ctx) => ctx.db.query("proposals").first()))!;
  await t.mutation(internal.matchmaker.respondForAgent, { userId: ada, proposalId: proposal._id, answer: "accept", reason: null });
  const { conversationId } = await t.mutation(internal.matchmaker.respondForAgent, { userId: ben, proposalId: proposal._id, answer: "accept", reason: null });
  await t.run(async (ctx) => {
    await ctx.db.insert("memories", { userId: ada, title: "Poem", source: "Grok", supermemoryId: "doc1", createdAt: 1 });
    await ctx.db.insert("messages", { conversationId: conversationId!, senderId: ada, text: "Hi", createdAt: 2 });
    await ctx.db.insert("agentKeys", { userId: ada, keyHash: "h", hint: "abcd", createdAt: 1, lastUsedAt: null, lastAgent: null });
    await ctx.db.insert("facets", { intentionId: need, userId: ada, field: "aim", searchKey: "on:aim", text: "x", embedding: new Array(1536).fill(0), revision: 1 });
    await ctx.db.insert("facets", { intentionId: offer, userId: ben, field: "aim", searchKey: "on:aim", text: "y", embedding: new Array(1536).fill(0), revision: 1 });
  });

  await t.mutation(internal.account.beginEraseFor, { userId: ada });
  await t.mutation(internal.account.leaveMatching, { userId: ada });
  let steps = 0;
  while (!(await t.mutation(internal.account.eraseAccountStep, { userId: ada }))) assert.ok(++steps < 200, "deletion must finish");

  const left = await t.run(async (ctx) => {
    const out: Record<string, number> = {};
    for (const table of TABLES) out[table] = (await ctx.db.query(table).collect()).length;
    return { out, ada: await ctx.db.get(ada), bensIntention: await ctx.db.get(offer), bensFacets: await ctx.db.query("facets").withIndex("by_user", (q) => q.eq("userId", ben)).collect() };
  });
  assert.deepEqual(left.out, { ...Object.fromEntries(TABLES.map((x) => [x, 0])), intentions: 1, facets: 1 });
  assert.ok(left.bensIntention);
  assert.equal(left.bensFacets.length, 1);
  assert.deepEqual(Object.keys(left.ada!).sort(), ["_creationTime", "_id"], "the user row stays, empty, because the sign-in provider maps to it");
});
