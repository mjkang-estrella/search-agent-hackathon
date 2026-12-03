import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../convex/_generated/api";
import { sha256Hex } from "../convex/secrets";
import { backend, intention, member } from "./helpers";

test("signed-out callers see nothing and can change nothing", async () => {
  const t = backend();
  assert.equal(await t.query(api.members.viewer, {}), null);
  assert.equal(await t.query(api.board.get, {}), null);
  assert.equal(await t.query(api.board.overview, {}), null);
  assert.deepEqual(await t.query(api.matchmaker.inbox, {}), { waiting: [], sent: [], connected: [], closed: [] });
  assert.deepEqual(await t.query(api.chat.listConversations, {}), []);
  await assert.rejects(t.mutation(api.matchmaker.respond, { proposalId: "x" as never, answer: "accept" }));
  await assert.rejects(t.mutation(api.agentAccess.issueKey, {}), /Sign in/);
  await assert.rejects(t.action(api.intentions.addMemory, { text: "I want to learn to sail this summer." }), /Sign in/);
});

test("a signed-in user without an invite is not a member", async () => {
  const t = backend();
  const stranger = await t.run((ctx) => ctx.db.insert("users", { name: "Stranger" }));
  const as = t.withIdentity({ subject: stranger });
  assert.equal((await as.query(api.members.viewer, {}))!.member, false);
  assert.equal(await as.query(api.board.get, {}), null);
  await assert.rejects(as.mutation(api.agentAccess.issueKey, {}), /invite-only/);
  await assert.rejects(as.action(api.intentions.addMemory, { text: "I want to learn to sail this summer." }), /invite-only/);
});

test("an invite link makes a user a member until it is used up, expired, or turned off", async () => {
  const t = backend();
  const admin = await member(t, "Admin", { role: "admin" });
  const url = await t.withIdentity({ subject: admin }).mutation(api.members.createInvite, { label: "Cohort", maxUses: 1, expiresInDays: 7 });
  const token = url.split("/join/")[1];
  assert.ok(token.startsWith("inv_"));
  const stored = await t.run((ctx) => ctx.db.query("invites").first());
  assert.equal(stored!.tokenHash, await sha256Hex(token), "only the hash is stored");
  assert.ok(!JSON.stringify(stored).includes(token));

  assert.equal(await t.query(api.members.checkInvite, { token }), null);
  assert.match((await t.query(api.members.checkInvite, { token: "inv_wrong" }))!, /not valid/);

  const first = await t.run((ctx) => ctx.db.insert("users", { name: "First" }));
  await t.withIdentity({ subject: first }).mutation(api.members.redeemInvite, { token });
  assert.equal((await t.withIdentity({ subject: first }).query(api.members.viewer, {}))!.member, true);

  const second = await t.run((ctx) => ctx.db.insert("users", { name: "Second" }));
  await assert.rejects(t.withIdentity({ subject: second }).mutation(api.members.redeemInvite, { token }), /used up/);

  const stranger = t.withIdentity({ subject: second });
  await assert.rejects(stranger.mutation(api.members.createInvite, { label: "x", maxUses: 5, expiresInDays: null }), /invite-only/);
  await assert.rejects(t.withIdentity({ subject: first }).mutation(api.members.createInvite, { label: "x", maxUses: 5, expiresInDays: null }), /Only an admin/);
});

test("an agent key works only as issued, only its hash is stored, and a new key replaces the old one", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const as = t.withIdentity({ subject: ada });
  const key = await as.mutation(api.agentAccess.issueKey, {});
  const stored = await t.run((ctx) => ctx.db.query("agentKeys").collect());
  assert.equal(stored.length, 1);
  assert.ok(!JSON.stringify(stored).includes(key));
  assert.equal(await t.mutation(internal.agentAccess.memberForKey, { key, agent: "Grok" }), ada);
  assert.equal(await t.mutation(internal.agentAccess.memberForKey, { key: `${key}x`, agent: null }), null);
  assert.equal((await as.query(api.agentAccess.getConnection, {})).key!.lastAgent, "Grok");

  const replacement = await as.mutation(api.agentAccess.issueKey, {});
  assert.equal(await t.mutation(internal.agentAccess.memberForKey, { key, agent: null }), null);
  assert.equal(await t.mutation(internal.agentAccess.memberForKey, { key: replacement, agent: null }), ada);

  await t.run((ctx) => ctx.db.patch(ada, { removedAt: 5 }));
  assert.equal(await t.mutation(internal.agentAccess.memberForKey, { key: replacement, agent: null }), null, "a removed member's key stops working");
});

test("a member cannot read or change another member's intention", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  const hers = await intention(t, ada, "Turn a poem into a song");
  const asBen = t.withIdentity({ subject: ben });
  await assert.rejects(asBen.query(api.intentions.getIntention, { intentionId: hers }), /not found/);
  await assert.rejects(asBen.mutation(api.intentions.setIntentionStatus, { intentionId: hers, status: "withdrawn" }), /not found/);
  await assert.rejects(asBen.mutation(api.intentions.setAudience, { intentionId: hers, audience: "private" }), /not found/);
});

test("a sensitive intention cannot be opened to member matching", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const id = await intention(t, ada, "Find a therapist", { audience: "private" });
  await t.run((ctx) => ctx.db.patch(id, { sensitive: "health" }));
  await assert.rejects(t.withIdentity({ subject: ada }).mutation(api.intentions.setAudience, { intentionId: id, audience: "network" }), /sensitive/);
});

test("an admin whose email leaves the list loses admin access at once", async () => {
  const t = backend();
  const admin = await member(t, "Admin", { role: "admin" });
  const asAdmin = t.withIdentity({ subject: admin });
  assert.equal((await asAdmin.query(api.members.viewer, {}))!.admin, true);
  process.env.RELAY_ADMIN_EMAILS = "someone-else@example.com";
  assert.equal((await asAdmin.query(api.members.viewer, {}))!.admin, false);
  await assert.rejects(asAdmin.query(api.members.listInvites, {}), /Only an admin/);
  await assert.rejects(asAdmin.query(api.chat.listReports, {}), /Only an admin/);
  assert.equal((await asAdmin.query(api.members.viewer, {}))!.member, true, "they stay a member");
});

test("the connector refuses a body that is not a JSON-RPC request before it looks at the key", async () => {
  const t = backend();
  for (const body of ["null", "123", "{}", "[]", JSON.stringify(new Array(11).fill({ jsonrpc: "2.0", id: 1, method: "ping" }))]) {
    const res = await t.fetch("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    assert.equal(res.status, 400, body.slice(0, 20));
  }
  const res = await t.fetch("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(res.status, 401);
});

test("an edit that puts a sensitive detail in any shown field takes the intention out of matching", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  const id = await intention(t, ada, "Find a running partner");
  await t.run((ctx) => ctx.db.insert("facets", { intentionId: id, userId: ada, field: "aim", searchKey: "on:aim", text: "x", embedding: new Array(1536).fill(0), revision: 1 }));
  const it = (await t.run((ctx) => ctx.db.get(id)))!;
  await t.withIdentity({ subject: ada }).mutation(api.intentions.updateIntention, {
    intentionId: id, expectedRevision: 1, card: { ...it.card, timing: "Mornings, after my chemo sessions on Tuesdays" },
  });
  const after = (await t.run((ctx) => ctx.db.get(id)))!;
  assert.equal(after.audience, "private");
  assert.equal(after.sensitive, "health");
  assert.equal((await t.run((ctx) => ctx.db.query("facets").collect())).length, 0, "the old card leaves the index in the same step");
});
