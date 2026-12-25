import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";
import test from "node:test";
import { policyDigestAt } from "../../dist/verify/policy-digest.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

test("a policy blob missing from a partial clone is unreadable, not fetched", async (t) => {
  const origin = await tmpRepo("policy-digest-origin");
  t.after(() => origin.cleanup());
  await origin.write("tenet.yaml", "level: observe\n");
  origin.git(["add", "."]);
  origin.git(["commit", "-qm", "root"]);
  origin.git(["config", "uploadpack.allowFilter", "true"]);
  const commit = origin.git(["rev-parse", "HEAD"]).trim();
  const clone = path.join(origin.path, "clone");
  origin.git(["clone", "-q", "--no-checkout", "--filter=blob:none", pathToFileURL(origin.path).href, clone]);
  const missing = () => origin.git(["-C", clone, "rev-list", "--objects", "--missing=print", "HEAD"])
    .split("\n").filter((line) => line.startsWith("?")).length;
  assert.equal(missing(), 1);
  assert.equal(await policyDigestAt(clone, commit), undefined);
  assert.equal(missing(), 1, "nothing was fetched");
});
