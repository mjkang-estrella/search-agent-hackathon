import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../convex/_generated/api";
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

test("deleting an account removes what other members' searches and reports hold about the member", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  const cy = await member(t, "Cy", { level: 0 });
  const need = await intention(t, ada, "Turn a poem into a song");
  const offer = await intention(t, ben, "Compose for lyricists", { kind: "offer" });
  // Ben's search found Ada, and Cy's search found Ada too but is held because Cy paused.
  const bens = await matchedRun(t, offer, need);
  const cys = await matchedRun(t, await intention(t, cy, "Lend a home studio", { kind: "offer" }), need);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId: bens.runId });
  await t.mutation(internal.matchmaker.proposeFromRun, { runId: cys.runId });
  await t.run(async (ctx) => {
    const conversationId = await ctx.db.insert("conversations", { proposalId: (await ctx.db.query("proposals").first())!._id, pairKey: "x", createdAt: 1, lastMessageAt: null, closedBy: null });
    await ctx.db.insert("blocks", { blockerId: ben, blockedId: ada, pairKey: "x", createdAt: 1 });
    await ctx.db.insert("reports", { reporterId: ben, reportedId: ada, conversationId, reason: "Spam", createdAt: 1, resolvedAt: null, resolvedBy: null });
    await ctx.db.insert("reports", { reporterId: ada, reportedId: ben, conversationId, reason: "Rude", createdAt: 1, resolvedAt: null, resolvedBy: null });
    await ctx.db.delete(conversationId);
  });
  assert.equal((await t.run((ctx) => ctx.db.query("heldMatches").collect())).length, 1);

  await t.mutation(internal.account.beginEraseFor, { userId: ada });
  let steps = 0;
  while (!(await t.mutation(internal.account.eraseAccountStep, { userId: ada }))) assert.ok(++steps < 200, "deletion must finish");

  const left = await t.run(async (ctx) => ({
    candidates: await ctx.db.query("candidates").collect(),
    notes: await ctx.db.query("counterpartPrivate").collect(),
    memberOptions: (await ctx.db.query("options").collect()).filter((o) => o.candidateId),
    held: await ctx.db.query("heldMatches").collect(),
    blocks: await ctx.db.query("blocks").collect(),
    reports: await ctx.db.query("reports").collect(),
    updates: await ctx.db.query("updates").collect(),
    runs: await ctx.db.query("runs").collect(),
  }));
  assert.deepEqual(
    { candidates: left.candidates.length, notes: left.notes.length, memberOptions: left.memberOptions.length, held: left.held.length, blocks: left.blocks.length, reports: left.reports.length, updates: left.updates.length },
    { candidates: 0, notes: 0, memberOptions: 0, held: 0, blocks: 0, reports: 0, updates: 0 },
  );
  assert.equal(left.runs.length, 2, "the other members keep their own searches");
  assert.ok(!JSON.stringify(await t.withIdentity({ subject: ben }).query(api.discovery.getDiscovery, { runId: bens.runId })).includes("poem"));
});

test("a deletion that fails at the memory store can be run again, and a removed member can delete too", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  await intention(t, ada, "Turn a poem into a song");
  process.env.SUPERMEMORY_API_KEY = "test";
  const real = globalThis.fetch;
  let status = 500;
  globalThis.fetch = (async () => new Response("{}", { status })) as typeof fetch;
  try {
    const asAda = t.withIdentity({ subject: ada });
    await assert.rejects(asAda.action(api.account.deleteAccount, {}));
    assert.equal((await t.run((ctx) => ctx.db.query("intentions").collect())).length, 1, "nothing is half deleted");
    assert.equal((await t.run((ctx) => ctx.db.get(ada)))!.removedAt, undefined, "the member keeps their account and can try again from Settings");
    status = 200;
    await asAda.action(api.account.deleteAccount, {});
    assert.equal((await t.run((ctx) => ctx.db.query("intentions").collect())).length, 0);
    assert.deepEqual(Object.keys((await t.run((ctx) => ctx.db.get(ada)))!).sort(), ["_creationTime", "_id"]);

    // An account an admin removed can still be deleted, and stays removed afterwards.
    const ben = await member(t, "Ben");
    await intention(t, ben, "Compose for lyricists", { kind: "offer" });
    const admin = await member(t, "Admin", { role: "admin" });
    await t.withIdentity({ subject: admin }).mutation(api.members.removeMember, { userId: ben });
    await t.withIdentity({ subject: ben }).action(api.account.deleteAccount, {});
    assert.equal((await t.run((ctx) => ctx.db.query("intentions").collect())).length, 0);
    const row = (await t.run((ctx) => ctx.db.get(ben)))!;
    assert.equal(row.banned, true);
    assert.ok(row.removedAt !== undefined && row.name === undefined);
    const url = await t.withIdentity({ subject: admin }).mutation(api.members.createInvite, { label: "x", maxUses: 5, expiresInDays: null });
    await assert.rejects(t.withIdentity({ subject: ben }).mutation(api.members.redeemInvite, { token: url.split("/join/")[1] }), /removed/);
  } finally {
    globalThis.fetch = real;
    delete process.env.SUPERMEMORY_API_KEY;
  }
});

test("a memory that finishes saving after the account is gone is not written", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  await t.mutation(internal.account.beginEraseFor, { userId: ada });
  await assert.rejects(t.mutation(internal.intentions.insertMemory, { userId: ada, title: "Poem", source: null, supermemoryId: "doc1", drafts: [] }), /no longer on Relay/);
  assert.equal((await t.run((ctx) => ctx.db.query("memories").collect())).length, 0);
});

test("the daily limit holds when two saves finish at the same time", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  process.env.DAILY_MEMORY_LIMIT = "1";
  try {
    await t.mutation(internal.intentions.insertMemory, { userId: ada, title: "One", source: null, supermemoryId: "doc1", drafts: [] });
    await assert.rejects(t.mutation(internal.intentions.insertMemory, { userId: ada, title: "Two", source: null, supermemoryId: "doc2", drafts: [] }), /a day/);
  } finally {
    delete process.env.DAILY_MEMORY_LIMIT;
  }
});
