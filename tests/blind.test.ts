import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../convex/_generated/api";
import { backend, intention, matchedRun, member } from "./helpers";

/** Ben offers composing and Ada needs it. Ben's own run found Ada, so Ben is asked second. */
async function offerSideRun() {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  const need = await intention(t, ada, "Turn a poem into a song", { kind: "need" });
  const offer = await intention(t, ben, "Compose for lyricists", { kind: "offer" });
  const run = await matchedRun(t, offer, need);
  return { t, ada, ben, need, offer, ...run, asBen: t.withIdentity({ subject: ben }), asAda: t.withIdentity({ subject: ada }) };
}

const memberWays = (board: { memories: { intentions: { ways: { member: unknown }[] }[] }[] } | null) =>
  board!.memories.flatMap((m) => m.intentions.flatMap((i) => i.ways.filter((w) => w.member)));

test("the member who is asked second learns nothing about the match until the first member accepts", async () => {
  const { t, ada, asBen, runId } = await offerSideRun();
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });

  // Ben's run found Ada, but Ada has not answered. Ben's board and run page say only that a member was checked.
  assert.equal(memberWays(await asBen.query(api.board.get, {})).length, 0);
  const view = (await asBen.query(api.discovery.getDiscovery, { runId }))!;
  assert.deepEqual(view.candidates.map((c) => [c.label, c.outcome]), [["A member", null]]);
  assert.equal(view.options.filter((o) => o.candidateId).length, 0);
  assert.ok(!JSON.stringify(view).includes("poem"), "nothing from the other member's card reaches the run page");
  assert.equal((await asBen.query(api.board.overview, {}))!.intentions[0].found, 0);

  const proposal = (await t.run((ctx) => ctx.db.query("proposals").first()))!;
  await t.mutation(internal.matchmaker.respondForAgent, { userId: ada, proposalId: proposal._id, answer: "accept", reason: null });

  // Now the proposal has reached Ben, and the board shows what the proposal says, without a name.
  const ways = memberWays(await asBen.query(api.board.get, {})) as { member: { wants: string; proposalId: string } }[];
  assert.equal(ways.length, 1);
  assert.equal(ways[0].member.proposalId, proposal._id);
  assert.equal(ways[0].member.wants, "Turn a poem into a song aim");
  assert.ok(!JSON.stringify(ways).includes("Ada"));
  assert.equal((await asBen.query(api.discovery.getDiscovery, { runId }))!.candidates[0].label, 'a member working on "Turn a poem into a song"');
});

test("a match that is never proposed is never described", async () => {
  for (const reason of ["declined-by-agent", "held", "first-declined"] as const) {
    const t = backend();
    const ada = await member(t, "Ada");
    const ben = await member(t, "Ben", { level: reason === "held" ? 0 : undefined });
    const need = await intention(t, ada, "Turn a poem into a song", { kind: "need" });
    const offer = await intention(t, ben, "Compose for lyricists", { kind: "offer" });
    const { runId } = await matchedRun(t, need, offer, { outcome: reason === "declined-by-agent" ? "decline" : "compatible" });
    await t.mutation(internal.matchmaker.proposeFromRun, { runId });
    if (reason === "first-declined") {
      const p = (await t.run((ctx) => ctx.db.query("proposals").first()))!;
      await t.mutation(internal.matchmaker.respondForAgent, { userId: ada, proposalId: p._id, answer: "decline", reason: "not_relevant" });
    }
    const asAda = t.withIdentity({ subject: ada });
    assert.equal(memberWays(await asAda.query(api.board.get, {})).length, 0, reason);
    assert.ok(!JSON.stringify(await asAda.query(api.discovery.getDiscovery, { runId })).includes("Compose"), reason);
  }
});

test("the member who is asked first sees the match on their board as soon as it is proposed", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  const { runId } = await matchedRun(t, await intention(t, ada, "Turn a poem into a song"), await intention(t, ben, "Compose for lyricists", { kind: "offer" }));
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const asAda = t.withIdentity({ subject: ada });
  const ways = memberWays(await asAda.query(api.board.get, {}));
  assert.equal(ways.length, 1);
  assert.ok(!JSON.stringify(ways).includes("Ben"));

  // What the search itself wrote about the member stays out. The board and the run page use the blind card.
  const option = (await asAda.query(api.discovery.getDiscovery, { runId }))!.options.find((o) => o.candidateId)!;
  for (const shown of [JSON.stringify(ways), JSON.stringify(option)]) {
    assert.ok(!shown.includes("A fit.") && !shown.includes("Wait for Relay."), "the search's own summary and next step are replaced");
  }
  assert.equal(option.summary, "Their agent says this fits.");
});

test("what a member's agent says about a match is stored without that member's name or contact details", async () => {
  const { t, candidateId } = await offerSideRun();
  await t.mutation(internal.discovery.patchCandidate, {
    candidateId, counterpart: { outcome: "compatible", sharedNote: "Ada is free on Fridays, write to (@ada_sings) or ada@example.com.", questions: ["Can Ada travel?"] },
  });
  const stored = JSON.stringify((await t.run((ctx) => ctx.db.get(candidateId)))!.counterpart);
  assert.ok(!/Ada|ada_sings|example\.com/.test(stored), stored);
  assert.ok(stored.includes("free on Fridays"));

  // A decline keeps the note as the reason, and the same rule applies to it.
  await t.mutation(internal.discovery.patchCandidate, { candidateId, status: "rejected", rejectionReason: "The member's agent declined: Ada cannot make Fridays, try @ada_sings." });
  assert.equal((await t.run((ctx) => ctx.db.get(candidateId)))!.rejectionReason, "The member's agent declined: [removed] cannot make Fridays, try [removed].");
});

test("an option the search wrote about a member without linking it to one is not shown", async () => {
  const { t, asBen, runId } = await offerSideRun();
  await t.run(async (ctx) => {
    const linked = (await ctx.db.query("options").first())!;
    const { _id, _creationTime, ...row } = linked;
    void _id; void _creationTime;
    await ctx.db.insert("options", { ...row, candidateId: null, excluded: true, excludedReason: "The option names a member who did not pass the checks", summary: "A member who turns a poem into a song" });
  });
  assert.ok(!JSON.stringify(await asBen.query(api.discovery.getDiscovery, { runId })).includes("poem"));
});

test("a search that is still working writes nothing about a member who left, or into a search that was deleted", async () => {
  const { t, ada, ben, need, offer, runId } = await offerSideRun();
  const row = { intentionId: need, userId: ada, intentionRevision: 1, retrievedBy: ["aim"], similarity: 0.9, networkCard: { title: "t", aim: "a", blocker: null, contributions: [], timing: null, hardConstraints: [], softConstraints: [] } };
  await t.mutation(internal.account.beginEraseFor, { userId: ada });
  assert.deepEqual(await t.mutation(internal.discovery.insertCandidates, { runId, rows: [row] }), [null]);

  // Ben deletes his account while his own search and a new plan are still on their way.
  await t.mutation(internal.account.beginEraseFor, { userId: ben });
  while (!(await t.mutation(internal.account.eraseAccountStep, { userId: ben }))) {}
  await assert.rejects(t.mutation(internal.discovery.insertHypotheses, { runId, rows: [] }), /deleted/);
  await t.mutation(internal.discovery.logEvent, { runId, stage: "complete", kind: "stage", status: "failed", label: "Run failed", durationMs: null, error: null });
  assert.equal(await t.mutation(internal.discovery.patchRun, { runId, status: "failed" }), false);
  await assert.rejects(t.mutation(internal.intentions.insertPlan, { intentionId: offer, revision: 1, hypotheses: [], capabilities: [], proposedQueries: [], peopleQueries: [], rejectedQueries: [], model: "test" }), /deleted/);
  const left = await t.run(async (ctx) => ({ events: await ctx.db.query("runEvents").collect(), plans: await ctx.db.query("solutionPlans").collect() }));
  assert.deepEqual([left.events.length, left.plans.length], [0, 0]);
  // The connector checked Ben's key before the deletion finished. Its later writes are refused.
  await assert.rejects(t.mutation(internal.agentAccess.setWebhookForAgent, { userId: ben, url: "https://hooks.example.com/wake", secret: null }), /no longer on Relay/);
  await assert.rejects(t.mutation(internal.agentView.adjustProactiveness, { userId: ben, change: "more" }), /no longer on Relay/);
  await assert.rejects(t.mutation(internal.agentView.takeUpdates, { userId: ben }), /no longer on Relay/);
  await assert.rejects(t.query(internal.intentions.memoriesToday, { userId: ben }), /no longer on Relay/, "a save stops before its text is sent anywhere");
  await assert.rejects(t.mutation(internal.matchmaker.respondForAgent, { userId: ben, proposalId: "x", answer: "decline", reason: null }), /no longer on Relay/);
});

test("ranking that finishes after a member deleted their account writes no option about them", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  const { runId, candidateId } = await matchedRun(t, await intention(t, ada, "Turn a poem into a song"), await intention(t, ben, "Compose for lyricists", { kind: "offer" }));
  const row = await t.run(async (ctx) => {
    const { _id, _creationTime, runId: _run, ...rest } = (await ctx.db.query("options").first())!;
    void _id; void _creationTime; void _run;
    return rest;
  });
  await t.mutation(internal.account.beginEraseFor, { userId: ben });
  while (!(await t.mutation(internal.account.eraseAccountStep, { userId: ben }))) {}
  assert.equal(await t.run((ctx) => ctx.db.get(candidateId)), null);
  await t.mutation(internal.discovery.insertOptions, { runId, rows: [row, { ...row, kind: "public", candidateId: null }] });
  const options = await t.run((ctx) => ctx.db.query("options").collect());
  assert.deepEqual(options.map((o) => o.candidateId), [null], "only the public option is written");
});

test("a removed member can no longer open their searches", async () => {
  const { t, ben, asBen, runId } = await offerSideRun();
  const admin = await member(t, "Admin", { role: "admin" });
  await t.withIdentity({ subject: admin }).mutation(api.members.removeMember, { userId: ben });
  assert.equal(await asBen.query(api.discovery.getDiscovery, { runId }), null);
  assert.equal(await asBen.query(api.board.get, {}), null);
});
