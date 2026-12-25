// Approvals by risk at `assure`: nobody approves their own change. Split from approvals-by-risk.test.ts for time only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { definition, owed, world } from "./approvals-world.ts";

test("at assure a review by someone who committed to the change, or with committers unknown, does not count", async (t) => {
  const bob = { lane: "careful", reviews: [{ actor: "bob" }] } as const;
  const approvalsLine = async (level: "verify" | "assure", committers?: string[] | null) =>
    (await world(t, { ...bob, reviews: [...bob.reviews], level, ...(committers === undefined ? {} : { committers }) })).why;
  assert.doesNotMatch(await approvalsLine("assure", ["someone"]), owed, "an independent reviewer");
  for (const [name, committers] of [["committed", ["someone", "bob"]], ["unknown", null], ["no list", undefined]] as const) {
    assert.match(await approvalsLine("assure", committers === undefined ? undefined : committers && [...committers]), owed, name);
  }
  assert.doesNotMatch(await approvalsLine("verify", ["someone", "bob"]), owed, "verify is as before");
  assert.doesNotMatch(await approvalsLine("verify", null), owed, "verify is as before");
});

test("at assure a definition approver who then commits, or with committers unknown, does not count", async (t) => {
  const bob = { lane: "careful", definedBy: "bob" } as const;
  const approvalsLine = async (level: "verify" | "assure", committers?: string[] | null) =>
    (await world(t, { ...bob, level, ...(committers === undefined ? {} : { committers }) })).why;
  assert.doesNotMatch(await approvalsLine("assure", ["someone"]), owed, "an independent approver");
  assert.match(await approvalsLine("assure", ["someone", "bob"]), owed, "approved first, committed later");
  const unknown = await approvalsLine("assure", null);
  assert.match(unknown, owed, "committers unreadable");
  assert.match(unknown, /committers of this change could not all be read/u);
  assert.doesNotMatch(await approvalsLine("verify", ["someone", "bob"]), owed, "verify is as before");
});

test("at assure an owner who lists a bot's account as their own does not count", async (t) => {
  const approvalsLine = async (level: "verify" | "assure", bobAlso: string[]) =>
    (await world(t, { lane: "careful", reviews: [{ actor: "bob" }], committers: ["someone"], level, bobAlso })).why;
  assert.match(await approvalsLine("assure", ["Robot"]), owed, "a listed bot is one of their accounts");
  assert.doesNotMatch(await approvalsLine("assure", ["bob-alt"]), owed, "a second account that wrote nothing");
  assert.doesNotMatch(await approvalsLine("verify", ["Robot"]), owed, "verify is as before");
});
