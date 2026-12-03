import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../convex/_generated/api";
import { backend, intention, matchedRun, member } from "./helpers";

/**
 * Runs `fn` with the network replaced by `fake`, then puts the real fetch back. Address lookups are answered
 * here: every name points at a public address unless `addresses` says otherwise.
 */
async function withFetch(fake: (url: string, init: RequestInit) => Promise<Response>, fn: () => Promise<unknown>, addresses: Record<string, string[]> = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (!String(url).startsWith("https://cloudflare-dns.com/")) return fake(String(url), init);
    const q = new URL(String(url)).searchParams;
    const found = addresses[q.get("name")!] ?? ["93.184.216.34"];
    const wanted = q.get("type") === "A" ? found.filter((a) => !a.includes(":")) : found.filter((a) => a.includes(":"));
    return Response.json({ Status: 0, Answer: wanted.map((data) => ({ type: data.includes(":") ? 28 : 1, data })) });
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
}

async function wakeFor(webhook: { url: string; secret: string | null }) {
  const t = backend();
  const ada = await member(t, "Ada");
  const ben = await member(t, "Ben");
  await t.withIdentity({ subject: ada }).mutation(api.agentAccess.setWebhook, webhook);
  const first = await matchedRun(t, await intention(t, ada, "Turn a poem into a song"), await intention(t, ben, "Compose for lyricists", { kind: "offer" }));
  const cy = await member(t, "Cy");
  const second = await matchedRun(t, await intention(t, ada, "Record a demo"), await intention(t, cy, "Lend a home studio", { kind: "offer" }));
  await t.mutation(internal.matchmaker.proposeFromRun, { runId: first.runId });
  await t.mutation(internal.matchmaker.proposeFromRun, { runId: second.runId });
  const wakes = await t.run((ctx) => ctx.db.query("wakes").collect());
  return { t, ada, wakes };
}

test("a burst of updates wakes the agent once, with its key and a summary that names nobody", async () => {
  const { t, ada, wakes } = await wakeFor({ url: "https://hooks.example.com/wake", secret: "s3cret" });
  assert.equal(wakes.length, 1);
  const calls: { url: string; init: RequestInit }[] = [];
  await withFetch(
    async (url, init) => {
      calls.push({ url, init });
      return new Response("ok");
    },
    () => t.action(internal.delivery.wake, { wakeId: wakes[0]._id }),
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://hooks.example.com/wake");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer s3cret");
  const body = JSON.parse(calls[0].init.body as string);
  assert.equal(body.count, 2);
  assert.ok(!/Ben|Cy/.test(calls[0].init.body as string));
  assert.equal((await t.run((ctx) => ctx.db.query("wakes").collect())).length, 0);
  assert.equal((await t.withIdentity({ subject: ada }).query(api.agentAccess.getConnection, {})).webhook!.lastOk, true);
});

test("a failing webhook is retried twice, then Relay stops and records why", async () => {
  const { t, ada, wakes } = await wakeFor({ url: "https://hooks.example.com/wake", secret: null });
  await withFetch(async () => new Response("no", { status: 500 }), async () => {
    for (const attemptsBefore of [0, 1]) {
      await t.action(internal.delivery.wake, { wakeId: wakes[0]._id });
      assert.equal((await t.run((ctx) => ctx.db.get(wakes[0]._id)))!.attempts, attemptsBefore + 1);
    }
    await t.action(internal.delivery.wake, { wakeId: wakes[0]._id });
  });
  assert.equal(await t.run((ctx) => ctx.db.get(wakes[0]._id)), null);
  const webhook = (await t.withIdentity({ subject: ada }).query(api.agentAccess.getConnection, {})).webhook!;
  assert.equal(webhook.lastOk, false);
  assert.match(webhook.lastError!, /500/);
  // The updates are still there for the agent's next call.
  assert.equal((await t.mutation(internal.agentView.takeUpdates, { userId: ada })).proposalsWaitingForAnswer.length, 2);
});

test("a webhook on a private address is refused when it is set", async () => {
  const t = backend();
  const ada = await member(t, "Ada");
  await assert.rejects(t.withIdentity({ subject: ada }).mutation(api.agentAccess.setWebhook, { url: "https://169.254.169.254/latest", secret: null }), /public address/);
  await assert.rejects(t.mutation(internal.agentAccess.setWebhookForAgent, { userId: ada, url: "http://example.com/x", secret: null }), /https/);
});

test("a webhook whose name points at a private address is not called", async () => {
  const { t, ada, wakes } = await wakeFor({ url: "https://hooks.example.com/wake", secret: "s3cret" });
  for (const address of ["10.0.0.5", "169.254.169.254", "100.100.100.200", "fd00::1"]) {
    let called = 0;
    await withFetch(async () => { called++; return new Response("ok"); }, () => t.action(internal.delivery.wake, { wakeId: wakes[0]._id }), { "hooks.example.com": ["93.184.216.34", address] });
    assert.equal(called, 0, address);
    assert.match((await t.withIdentity({ subject: ada }).query(api.agentAccess.getConnection, {})).webhook!.lastError!, /public address/);
  }
  // Addresses in ranges that are not public are refused when the webhook is set, too.
  for (const url of ["https://100.64.0.1/hook", "https://[fd00::1]/hook", "https://224.0.0.1/hook"]) {
    await assert.rejects(t.withIdentity({ subject: ada }).mutation(api.agentAccess.setWebhook, { url, secret: null }), /public address/);
  }
});

test("an update that arrives while the agent is being woken gets a wake of its own", async () => {
  const { t, ada, wakes } = await wakeFor({ url: "https://hooks.example.com/wake", secret: null });
  await withFetch(
    async () => {
      // The call is still open when a new message arrives. It finds the wake row and starts no second wake.
      await t.run((ctx) => ctx.db.insert("updates", { userId: ada, kind: "message", proposalId: null, conversationId: null, summary: "New message in Relay", createdAt: Date.now() + 1, seenAt: null }));
      return new Response("ok");
    },
    () => t.action(internal.delivery.wake, { wakeId: wakes[0]._id }),
  );
  assert.equal((await t.run((ctx) => ctx.db.query("wakes").collect())).length, 1, "the wake stays open for the later update");

  let calls = 0;
  await withFetch(async () => { calls++; return new Response("ok"); }, () => t.action(internal.delivery.wake, { wakeId: wakes[0]._id }));
  assert.equal(calls, 1);
  assert.equal((await t.run((ctx) => ctx.db.query("wakes").collect())).length, 0);
});

test("a long backlog of unread updates does not hide one that arrives during the wake", async () => {
  const { t, ada, wakes } = await wakeFor({ url: "https://hooks.example.com/wake", secret: null });
  await t.run(async (ctx) => {
    for (let i = 0; i < 100; i++) await ctx.db.insert("updates", { userId: ada, kind: "message", proposalId: null, conversationId: null, summary: "Old", createdAt: 1, seenAt: null });
  });
  await withFetch(
    async () => {
      await t.run((ctx) => ctx.db.insert("updates", { userId: ada, kind: "message", proposalId: null, conversationId: null, summary: "New", createdAt: Date.now() + 1, seenAt: null }));
      return new Response("ok");
    },
    () => t.action(internal.delivery.wake, { wakeId: wakes[0]._id }),
  );
  assert.equal((await t.run((ctx) => ctx.db.query("wakes").collect())).length, 1);
});
