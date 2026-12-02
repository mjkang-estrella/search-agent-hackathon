import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../convex/_generated/api";
import { backend, intention, matchedRun, member } from "./helpers";

/** Runs `fn` with the network replaced by `fake`, then puts the real fetch back. */
async function withFetch(fake: (url: string, init: RequestInit) => Promise<Response>, fn: () => Promise<unknown>) {
  const real = globalThis.fetch;
  globalThis.fetch = fake as typeof fetch;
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
