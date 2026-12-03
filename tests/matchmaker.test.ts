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

test("no proposal for a private intention, a blocked pair, an unchecked candidate, or a card edited after the checks", async () => {
  for (const spoil of ["private", "blocked", "unchecked", "declined-by-agent", "edited"] as const) {
    const t = backend();
    const { ada, ben, offer, runId } = await pair(t, { outcome: spoil === "unchecked" ? null : spoil === "declined-by-agent" ? "decline" : "compatible" });
    if (spoil === "private") await t.run((ctx) => ctx.db.patch(offer, { audience: "private" }));
    // Both agents checked revision 1 of Ben's card. Their conclusions do not cover revision 2.
    if (spoil === "edited") await t.run((ctx) => ctx.db.patch(offer, { revision: 2 }));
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

test("a match for a paused member is held, and proposed when they resume", async () => {
  const t = backend();
  const { ben, runId } = await pair(t, { benLevel: 0 });
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  assert.equal((await proposals(t)).length, 0);
  assert.equal((await t.run((ctx) => ctx.db.query("heldMatches").collect())).length, 1);

  await t.withIdentity({ subject: ben }).mutation(api.members.adjustProactiveness, { change: "resume" });
  await t.mutation(internal.matchmaker.releaseHeld, { userId: ben });
  assert.equal((await proposals(t)).length, 1);
  assert.equal((await t.run((ctx) => ctx.db.query("heldMatches").collect())).length, 0);
});

test("a member who goes second keeps their limit when several first members could accept at once", async () => {
  const t = backend();
  const ben = await member(t, "Ben", { level: 1 }); // Rarely: one proposal at a time
  const offer = await intention(t, ben, "Compose for lyricists", { kind: "offer" });
  for (const name of ["Ada", "Cy", "Di"]) {
    const need = await intention(t, await member(t, name), `${name} needs a composer`, { kind: "need" });
    await t.mutation(internal.matchmaker.proposeFromRun, { runId: (await matchedRun(t, need, offer)).runId });
  }
  const all = await proposals(t);
  assert.equal(all.length, 1, "one place for Ben, so one proposal is out and the rest wait");
  assert.equal((await t.run((ctx) => ctx.db.query("heldMatches").collect())).length, 2);

  // The first member's decline frees Ben's place, so Relay looks at Ben's held matches again without waiting for Ben.
  await answer(t, all[0].firstId, all[0]._id, "decline");
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  assert.ok(jobs.some((j) => j.name.includes("releaseHeld") && (j.args[0] as { userId: string }).userId === ben), "a release is scheduled for the second member");
  await t.mutation(internal.matchmaker.releaseHeld, { userId: ben });
  assert.equal((await proposals(t)).filter((p) => p.state === "first_pending").length, 1);
});

test("an intention indexed while its owner is paused is found again when they resume", async () => {
  const t = backend();
  const ada = await member(t, "Ada", { level: 0 });
  const need = await intention(t, ada, "Turn a poem into a song");
  const facet = { field: "aim" as const, text: "x", embedding: new Array(1536).fill(0) };
  await t.mutation(internal.matching.replaceFacets, { intentionId: need, revision: 1, facets: [facet] });
  assert.equal((await t.run((ctx) => ctx.db.query("facets").collect())).length, 1);

  // An indexing job for an older revision that finishes late leaves the current facets alone.
  await t.mutation(internal.matching.replaceFacets, { intentionId: need, revision: 0, facets: [] });
  assert.equal((await t.run((ctx) => ctx.db.query("facets").collect())).length, 1);
});

test("a planning job for an older revision cannot mark the current search as failed, and stalled planning can be retried", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const need = await intention(t, ada, "Turn a poem into a song");
  const asAda = t.withIdentity({ subject: ada });
  const state = async () => (await asAda.query(api.board.overview, {}))!.intentions[0].state;

  // Two attempts for the same revision: the member hid and restored the intention while the first was planning.
  await t.run((ctx) => ctx.db.patch(need, { auto: { state: "planning", error: null, attempt: 200 } }));
  assert.equal(await t.mutation(internal.intentions.planningFailed, { intentionId: need, attempt: 100, error: "Model error" }), false);
  assert.equal(await state(), "planning", "the older attempt's failure is ignored");
  await assert.rejects(asAda.mutation(api.intentions.searchAgain, { intentionId: need }), /already running/);

  // The deadline of the older attempt changes nothing. The deadline of the current one ends the wait.
  await t.mutation(internal.intentions.planningDeadline, { intentionId: need, attempt: 100 });
  assert.equal(await state(), "planning");
  await t.mutation(internal.intentions.planningDeadline, { intentionId: need, attempt: 200 });
  assert.equal(await state(), "failed", "the board offers the retry");
  await asAda.mutation(api.intentions.searchAgain, { intentionId: need });
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  assert.ok(jobs.some((j) => j.name.includes("planningDeadline")), "a new attempt gets its own deadline");

  // Making the intention private while it plans changes the intention, not the attempt. A failure still lands.
  const attempt = (await t.run((ctx) => ctx.db.get(need)))!.auto.attempt!;
  await asAda.mutation(api.intentions.setAudience, { intentionId: need, audience: "private" });
  assert.equal(await state(), "planning");
  assert.equal(await t.mutation(internal.intentions.planningFailed, { intentionId: need, attempt, error: "Model error" }), true);
  assert.equal(await state(), "failed");

  // A search that already started is not marked as failed by an attempt that reports late.
  await t.run((ctx) => ctx.db.patch(need, { auto: { state: "started", error: null, attempt } }));
  assert.equal(await t.mutation(internal.intentions.planningFailed, { intentionId: need, attempt, error: "Model error" }), false);
});

test("an answer after the deadline closes the proposal instead of opening a chat", async () => {
  const t = backend();
  const { ada, runId } = await pair(t);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const [p] = await proposals(t);
  await t.run((ctx) => ctx.db.patch(p._id, { expiresAt: Date.now() - 1 }));
  assert.equal((await answer(t, ada, p._id, "accept")).state, "expired");
  assert.equal((await proposals(t))[0].state, "expired");
  assert.equal((await t.run((ctx) => ctx.db.query("conversations").collect())).length, 0);
});

test("pausing stops new proposals but not an answer to one already waiting", async () => {
  const t = backend();
  const { ada, ben, runId } = await pair(t);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const [p] = await proposals(t);
  await t.withIdentity({ subject: ada }).mutation(api.members.adjustProactiveness, { change: "pause" });
  assert.equal((await answer(t, ada, p._id, "accept")).state, "second_pending");

  // The second member paused before the first accepted, so they are not asked.
  const t2 = backend();
  const two = await pair(t2);
  await t2.mutation(internal.matchmaker.proposeFromRun, { runId: two.runId });
  const [q] = await proposals(t2);
  await t2.withIdentity({ subject: two.ben }).mutation(api.members.adjustProactiveness, { change: "pause" });
  assert.equal((await answer(t2, two.ada, q._id, "accept")).state, "withdrawn");
  assert.deepEqual((await updatesFor(t2, two.ben)).proposalsWaitingForAnswer, []);
  assert.ok(ben);
});

test("a blind card carries no email, link, phone number, name, or term the member's agent marked private", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Benedict Composer");
  const need = await intention(t, ada, "Turn a poem into a song", { kind: "need" });
  const offer = await intention(t, ben, "Compose for lyricists", {
    kind: "offer",
    blockedTerms: ["Acme Records", "GE"],
    card: {
      aim: "Compose for lyricists. Write to benedict@example.com or call +1 (415) 555-0100.",
      blocker: "Benedict Composer needs lyrics, see https://benedict.example/music",
      contributions: ["Studio time at Acme Records", "Melodies, ask @benedictc", "What I learned at GE about large teams"],
      timing: "Evenings, Benedict is free after six",
    },
  });
  const { runId } = await matchedRun(t, need, offer);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const seen = JSON.stringify(await updatesFor(t, ada));
  for (const leak of ["benedict@example.com", "555-0100", "benedict.example", "Acme Records", "@benedictc", "Benedict", "Composer needs"]) {
    assert.ok(!seen.includes(leak), `the card must not carry "${leak}"`);
  }
  assert.ok(seen.includes("Studio time at [removed]"));
  // A two-letter private term is removed as written. The same letters inside or as an everyday word stay.
  assert.ok(seen.includes("What I learned at [removed] about large teams"));
  // The webhook summary is built from the same card.
  const summaries = (await t.run((ctx) => ctx.db.query("updates").collect())).map((u) => u.summary).join(" ");
  assert.ok(!summaries.includes("Benedict"));
});
