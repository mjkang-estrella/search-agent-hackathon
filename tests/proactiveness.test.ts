import assert from "node:assert/strict";
import { test } from "node:test";
import { allowsProposal, applySignal, DEFAULT_PROACTIVENESS, levelOf } from "../lib/proactiveness";
import { safeWebhookUrl, sensitiveTopic } from "../lib/rules";

test("a member starts at Balanced: strong matches only, three waiting at once", () => {
  assert.equal(levelOf(undefined).name, "Balanced");
  assert.equal(allowsProposal(undefined, "strong_fit", 2), true);
  assert.equal(allowsProposal(undefined, "strong_fit", 3), false);
  assert.equal(allowsProposal(undefined, "possible_fit", 0), false);
});

test("a paused member gets nothing, and resuming returns them to the default", () => {
  const paused = applySignal(DEFAULT_PROACTIVENESS, "paused");
  assert.equal(allowsProposal(paused, "strong_fit", 0), false);
  assert.deepEqual(applySignal(paused, "accepted"), paused);
  assert.deepEqual(applySignal(paused, "resumed"), DEFAULT_PROACTIVENESS);
});

test("asking for more or fewer moves one level at once", () => {
  assert.equal(applySignal({ level: 2, streak: 0 }, "asked_more").level, 3);
  assert.equal(applySignal({ level: 4, streak: 0 }, "asked_more").level, 4);
  assert.equal(applySignal({ level: 2, streak: 0 }, "asked_fewer").level, 1);
  assert.equal(applySignal({ level: 1, streak: 0 }, "asked_fewer").level, 1, "only a pause stops proposals");
  assert.equal(applySignal({ level: 3, streak: 1 }, "declined_too_many").level, 2);
});

test("two declines in a row lower the level, one does not, and an accept in between resets the count", () => {
  const once = applySignal({ level: 2, streak: 0 }, "declined");
  assert.deepEqual(once, { level: 2, streak: -1 });
  assert.deepEqual(applySignal(once, "declined"), { level: 1, streak: 0 });
  assert.deepEqual(applySignal(once, "accepted"), { level: 2, streak: 1 });
  assert.deepEqual(applySignal(once, "declined_bad_timing"), once, "bad timing says nothing about volume");
});

test("two accepts in a row raise the level, but answers alone never reach Everything", () => {
  assert.deepEqual(applySignal({ level: 2, streak: 1 }, "accepted"), { level: 3, streak: 0 });
  assert.equal(applySignal({ level: 3, streak: 1 }, "accepted").level, 3);
});

test("a webhook must be a public https address without credentials", () => {
  assert.equal(safeWebhookUrl("https://hooks.example.com/wake/abc"), null);
  for (const bad of ["http://hooks.example.com/x", "https://localhost/x", "https://10.0.0.5/x", "https://192.168.1.2/x", "https://169.254.169.254/latest", "https://user:pw@example.com/x", "https://intranet/x", "not a url"]) {
    assert.notEqual(safeWebhookUrl(bad), null, bad);
  }
});

test("plain wording about a private matter is caught without the model", () => {
  assert.equal(sensitiveTopic("Find a therapist who takes my insurance"), "health");
  assert.equal(sensitiveTopic("Get out of debt before the eviction"), "money_trouble");
  assert.equal(sensitiveTopic("Get through my divorce"), "relationships");
  assert.equal(sensitiveTopic("Find a co-founder for a health data startup"), null);
});
