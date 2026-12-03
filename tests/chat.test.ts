import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../convex/_generated/api";
import { backend, intention, matchedRun, member, type Backend } from "./helpers";

async function connected(t: Backend) {
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  const need = await intention(t, ada, "Turn a poem into a song", { kind: "need" });
  const offer = await intention(t, ben, "Compose for lyricists", { kind: "offer" });
  const { runId } = await matchedRun(t, need, offer);
  await t.mutation(internal.matchmaker.proposeFromRun, { runId });
  const proposal = (await t.run((ctx) => ctx.db.query("proposals").first()))!;
  await t.mutation(internal.matchmaker.respondForAgent, { userId: ada, proposalId: proposal._id, answer: "accept", reason: null });
  const { conversationId } = await t.mutation(internal.matchmaker.respondForAgent, { userId: ben, proposalId: proposal._id, answer: "accept", reason: null });
  return { ada, ben, conversationId: conversationId!, asAda: t.withIdentity({ subject: ada }), asBen: t.withIdentity({ subject: ben }) };
}

test("the two connected members can chat, and nobody else can read it", async () => {
  const t = backend();
  const { ben, conversationId, asAda, asBen } = await connected(t);
  await t.mutation(internal.agentView.takeUpdates, { userId: ben }); // Ben's agent has picked up the connection
  await asAda.mutation(api.chat.sendMessage, { conversationId, text: "  Hi Ben!  " });
  await asAda.mutation(api.chat.sendMessage, { conversationId, text: "Are you free this week?" });

  const forBen = await asBen.query(api.chat.listConversations, {});
  assert.equal(forBen[0].unread, 2);
  assert.equal(forBen[0].other.name, "Ada");
  const page = await asBen.query(api.chat.listMessages, { conversationId, paginationOpts: { numItems: 10, cursor: null } });
  assert.deepEqual(page.page.map((m) => [m.text, m.mine]), [["Are you free this week?", false], ["Hi Ben!", false]]);

  const news = await t.mutation(internal.agentView.takeUpdates, { userId: ben });
  assert.equal(news.unreadChats[0].unread, 2);
  const pending = await t.run((ctx) => ctx.db.query("updates").withIndex("by_user_seen_at", (q) => q.eq("userId", ben)).collect());
  assert.equal(pending.filter((u) => u.kind === "message").length, 1, "two messages wake the agent once");

  await asBen.mutation(api.chat.markRead, { conversationId });
  assert.equal((await asBen.query(api.chat.listConversations, {}))[0].unread, 0);

  const cy = await member(t, "Cy");
  const asCy = t.withIdentity({ subject: cy });
  assert.equal(await asCy.query(api.chat.getConversation, { conversationId }), null);
  assert.equal(await asCy.query(api.chat.getConversation, { conversationId: "not-an-id" }), null);
  assert.deepEqual((await asCy.query(api.chat.listMessages, { conversationId, paginationOpts: { numItems: 10, cursor: null } })).page, []);
  await assert.rejects(asCy.mutation(api.chat.sendMessage, { conversationId, text: "hello" }), /not found/);
});

test("empty and oversized messages are refused", async () => {
  const t = backend();
  const { conversationId, asAda } = await connected(t);
  await assert.rejects(asAda.mutation(api.chat.sendMessage, { conversationId, text: "   " }), /Write a message/);
  await assert.rejects(asAda.mutation(api.chat.sendMessage, { conversationId, text: "x".repeat(4001) }), /limited to 4,000/);
});

test("a report blocks the pair, closes the chat, and reaches the admin with the conversation", async () => {
  const t = backend();
  const { ada, ben, conversationId, asAda, asBen } = await connected(t);
  await asBen.mutation(api.chat.sendMessage, { conversationId, text: "Buy my course" });
  await asAda.mutation(api.chat.reportMember, { conversationId, reason: "Spam instead of the introduction" });

  await assert.rejects(asBen.mutation(api.chat.sendMessage, { conversationId, text: "hello?" }), /closed/);
  assert.equal((await asAda.query(api.chat.getConversation, { conversationId }))!.closedByYou, true);

  // Blocked pairs are never matched again, whichever intention is involved.
  const again = await matchedRun(t, await intention(t, ben, "Find a lyricist", { kind: "need" }), await intention(t, ada, "Write lyrics", { kind: "offer" }));
  await t.mutation(internal.matchmaker.proposeFromRun, { runId: again.runId });
  assert.equal((await t.run((ctx) => ctx.db.query("proposals").collect())).length, 1);

  await assert.rejects(asAda.query(api.chat.listReports, {}), /Only an admin/);
  const admin = await member(t, "Admin", { role: "admin" });
  const asAdmin = t.withIdentity({ subject: admin });
  const [report] = await asAdmin.query(api.chat.listReports, {});
  assert.equal(report.reported.name, "Ben");
  assert.deepEqual(report.messages.map((m) => [m.fromReported, m.text]), [[true, "Buy my course"]]);
  await asAdmin.mutation(api.chat.resolveReport, { reportId: report._id });
  assert.deepEqual(await asAdmin.query(api.chat.listReports, {}), []);
});

test("nobody can write to a member who was removed", async () => {
  const t = backend();
  const { ben, conversationId, asAda } = await connected(t);
  const admin = await member(t, "Admin", { role: "admin" });
  await t.withIdentity({ subject: admin }).mutation(api.members.removeMember, { userId: ben });
  const view = (await asAda.query(api.chat.getConversation, { conversationId }))!;
  assert.equal(view.other.left, true);
  assert.equal(view.closed, true);
  assert.equal((await asAda.query(api.chat.listConversations, {}))[0].closed, true, "the list says so too");
  await assert.rejects(asAda.mutation(api.chat.sendMessage, { conversationId, text: "Still there?" }), /no longer on Relay/);
  assert.equal((await t.run((ctx) => ctx.db.query("updates").withIndex("by_user_seen_at", (q) => q.eq("userId", ben).eq("seenAt", null)).collect())).filter((u) => u.kind === "message").length, 0);
});
