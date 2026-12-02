import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { backend, intention, matchedRun, member, type Backend } from "./helpers";

/** Ada needs a composer. Ben offers composing. Ada's run found Ben, and both checks passed. */
async function pair(t: Backend, over: Parameters<typeof matchedRun>[3] & { adaLevel?: number; benLevel?: number } = {}) {
  const ada = await member(t, "Ada", { level: over.adaLevel });
  const ben = await member(t, "Ben", { level: over.benLevel });
  const need = await intention(t, ada, "Turn a poem into a song", { kind: "need" });
  const offer = await intention(t, ben, "Compose for lyricists", { kind: "offer" });
  const run = await matchedRun(t, need, offer, over);
  return { ada, ben, need, offer, ...run };
}

const proposals = (t: Backend) => t.run((ctx) => ctx.db.query("proposals").collect());
const updatesFor = (t: Backend, userId: Id<"users">) => t.mutation(internal.agentView.takeUpdates, { userId });
const answer = (t: Backend, userId: Id<"users">, proposalId: string, a: "accept" | "decline", reason: "not_relevant" | "too_many" | null = null) =>
  t.mutation(internal.matchmaker.respondForAgent, { userId, proposalId, answer: a, reason });

test("a finished run becomes one blind proposal, and only the member with the need hears about it", async () => {
  const t = backend();
  const { ada, ben, runId } = await pair(t);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  await t.mutation(internal.matchmaker.proposeFromRun, { runId }); // running again changes nothing
  const [p, ...rest] = await proposals(t);
  assert.equal(rest.length, 0);
  assert.equal(p.firstId, ada);
  assert.equal(p.state, "first_pending");

  const forAda = await updatesFor(t, ada);
  assert.equal(forAda.proposalsWaitingForAnswer.length, 1);
  assert.equal(forAda.proposalsWaitingForAnswer[0].theOtherPerson.workingOn, "Compose for lyricists");
  assert.ok(!JSON.stringify(forAda).includes("Ben"), "the proposal must not name the other member");

  const forBen = await updatesFor(t, ben);
  assert.deepEqual(forBen.proposalsWaitingForAnswer, []);
  await assert.rejects(answer(t, ben, p._id, "accept"), /Proposal not found/);
});

test("the member who offers goes second even when their own run found the match", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  const need = await intention(t, ada, "Turn a poem into a song", { kind: "need" });
  const offer = await intention(t, ben, "Compose for lyricists", { kind: "offer" });
  const { runId } = await matchedRun(t, offer, need);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const [p] = await proposals(t);
  assert.equal(p.firstId, ada);
  assert.equal(p.forFirst.yourTitle, "Turn a poem into a song");
  assert.equal(p.forFirst.why, "They need exactly what you offer.", "the first member reads what their own agent concluded");
});

test("both accepting opens a chat and shares names; neither name appears before that", async () => {
  const t = backend();
  const { ada, ben, runId } = await pair(t);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const [p] = await proposals(t);

  assert.equal((await answer(t, ada, p._id, "accept")).state, "second_pending");
  const forBen = await updatesFor(t, ben);
  assert.equal(forBen.proposalsWaitingForAnswer.length, 1);
  assert.ok(!JSON.stringify(forBen).includes("Ada"));
  await assert.rejects(answer(t, ada, p._id, "accept"), /not waiting for your answer/);

  const done = await answer(t, ben, p._id, "accept");
  assert.equal(done.state, "connected");
  assert.ok(done.conversationId);
  const adaNews = await updatesFor(t, ada);
  assert.equal(adaNews.newConnections[0].with, "Ben");
  assert.match(adaNews.newConnections[0].chat ?? "", new RegExp(`/chat/${done.conversationId}$`));
  assert.equal((await updatesFor(t, ben)).newConnections[0].with, "Ada");
});

test("a decline ends it quietly and the pair is never proposed again", async () => {
  const t = backend();
  const { ada, ben, need, offer, runId } = await pair(t);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const [p] = await proposals(t);
  await answer(t, ada, p._id, "decline", "not_relevant");
  assert.deepEqual((await updatesFor(t, ben)).proposalsWaitingForAnswer, []);

  const again = await matchedRun(t, offer, need);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId: again.runId });
  assert.equal((await proposals(t)).length, 1);
  assert.equal((await t.run((ctx) => ctx.db.get(ada)))!.proactiveness?.streak, -1);
});

test("a member with no room keeps the match on hold until they answer", async () => {
  const t = backend();
  const { ada, runId } = await pair(t, { adaLevel: 1 }); // Rarely: one proposal at a time
  const cy = await member(t, "Cy");
  const second = await matchedRun(t, (await t.run((ctx) => ctx.db.query("intentions").withIndex("by_user", (q) => q.eq("userId", ada)).first()))!._id, await intention(t, cy, "Arrange songs", { kind: "offer" }));
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  await t.mutation(internal.matchmaker.proposeFromRun, { runId: second.runId });
  assert.equal((await proposals(t)).length, 1);
  assert.equal((await t.run((ctx) => ctx.db.query("heldMatches").collect())).length, 1);

  const [first] = await proposals(t);
  await answer(t, ada, first._id, "decline", "not_relevant");
  await t.mutation(internal.matchmaker.releaseHeld, { userId: ada });
  assert.equal((await proposals(t)).length, 2);
  assert.equal((await t.run((ctx) => ctx.db.query("heldMatches").collect())).length, 0);
});

test("a possible fit waits until the member asks for more", async () => {
  const t = backend();
  const { ada, runId } = await pair(t, { fit: "possible_fit" });
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  assert.equal((await proposals(t)).length, 0);
  await t.mutation(internal.agentView.adjustProactiveness, { userId: ada, change: "more" });
  await t.mutation(internal.matchmaker.releaseHeld, { userId: ada });
  assert.equal((await proposals(t)).length, 0, "the other member is still at Balanced");
  const ben = (await t.run((ctx) => ctx.db.query("users").collect())).find((u) => u.name === "Ben")!._id;
  await t.mutation(internal.agentView.adjustProactiveness, { userId: ben, change: "more" });
  await t.mutation(internal.matchmaker.releaseHeld, { userId: ben });
  assert.equal((await proposals(t)).length, 1);
});

test("no proposal for a paused member, a private intention, a blocked pair, or an unchecked candidate", async () => {
  for (const spoil of ["paused", "private", "blocked", "unchecked", "declined-by-agent"] as const) {
    const t = backend();
    const { ada, ben, offer, runId } = await pair(t, { benLevel: spoil === "paused" ? 0 : undefined, outcome: spoil === "unchecked" ? null : spoil === "declined-by-agent" ? "decline" : "compatible" });
    if (spoil === "private") await t.run((ctx) => ctx.db.patch(offer, { audience: "private" }));
    if (spoil === "blocked") await t.run((ctx) => ctx.db.insert("blocks", { blockerId: ben, blockedId: ada, pairKey: ada < ben ? `${ada}|${ben}` : `${ben}|${ada}`, createdAt: 1 }));
    await t.mutation(internal.matchmaker.proposeFromRun, { runId });
    assert.equal((await proposals(t)).length, 0, spoil);
    assert.equal((await t.run((ctx) => ctx.db.query("heldMatches").collect())).length, 0, spoil);
  }
});

test("hiding an intention withdraws its open proposal, and an unanswered one lapses after a week", async () => {
  const t = backend();
  const { ada, need, runId } = await pair(t);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  await t.withIdentity({ subject: ada }).mutation(api.intentions.setIntentionStatus, { intentionId: need, status: "hidden" });
  assert.equal((await proposals(t))[0].state, "withdrawn");

  const t2 = backend();
  const two = await pair(t2);
  await t2.mutation(internal.matchmaker.proposeFromRun, { runId: two.runId });
  await t2.run(async (ctx) => ctx.db.patch((await ctx.db.query("proposals").first())!._id, { expiresAt: Date.now() - 1 }));
  await t2.mutation(internal.matchmaker.expire, {});
  assert.equal((await proposals(t2))[0].state, "expired");
  assert.equal((await t2.run((ctx) => ctx.db.get(two.ada)))!.proactiveness?.streak, -1);
});
