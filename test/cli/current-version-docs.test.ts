import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("[AB-2] current documentation separates release history from current availability", async () => {
  const paths = [
    "README.md",
    "docs/README.md",
    "docs/commands.md",
    "docs/getting-started.md",
    "docs/reference-runner.md",
    "docs/release-install.md",
    "docs/status.md",
    "docs/work-commands.md",
    "docs/quick-start/existing-repository.md",
    "docs/quick-start/new-project.md",
    "docs/quick-start/readme-first-screen.md",
    "docs/quick-start/README.md",
  ];
  const [readme, index, commands, gettingStarted, runner, release, status, work, ...quick] = await Promise.all(
    paths.map((filename) => readFile(filename, "utf8")),
  );
  assert.match(readme ?? "", /Added in 0\.4\.0, the careful lane/);
  assert.match(readme ?? "", /New in 0\.4\.8:/);
  assert.match(readme ?? "", /Added in 0\.4\.7:/);
  assert.match(readme ?? "", /Added in 0\.4\.6:/);
  assert.match(readme ?? "", /Added in 0\.4\.5:/);
  assert.match(readme ?? "", /Added in 0\.4\.4:/);
  assert.match(readme ?? "", /Added in 0\.4\.3:/);
  assert.match(readme ?? "", /Clearer errors and setup/);
  assert.match(readme ?? "", /Safer work numbers/);
  for (const text of [readme, gettingStarted]) {
    assert.match(text ?? "", /gh release download v<version> --repo vedprakash-m\/tenet --pattern "vedprakash-m-tenet-<version>\.tgz"/);
    assert.match(text ?? "", /gh release download v<version> --repo vedprakash-m\/tenet --pattern "SHA256SUMS"/);
  }
  assert.doesNotMatch(index ?? "", /Version 0\.4\.0/);
  assert.doesNotMatch(commands ?? "", /Work commands \(0\.4\.0\)/);
  assert.match(runner ?? "", /"version":"0\.4\.8"/);
  assert.doesNotMatch(runner ?? "", /ships in 0\.4\.0/);
  assert.match(release ?? "", /0\.4\.8 are the current pair on npm; 0\.4\.7, 0\.4\.6, 0\.4\.5, 0\.4\.4, 0\.4\.3, 0\.4\.1 and 0\.4\.0 remain available/);
  assert.doesNotMatch(release ?? "", /pending release|release is pending/);
  assert.match(status ?? "", /0\.4\.8 are the current pair on npm; 0\.4\.7, 0\.4\.6, 0\.4\.5, 0\.4\.4, 0\.4\.3, 0\.4\.1 and 0\.4\.0 remain available/);
  assert.doesNotMatch(status ?? "", /pending release|release is pending/);
  assert.match(status ?? "", /\| 0\.4\.0 \|/);
  assert.match(status ?? "", /\| Reference runner \|[^\n]*In 0\.4\.8, the runner takes a careful change through shaping, the Owner's approval, tests, build and verify/);
  assert.match(status ?? "", /\| Reference runner \|[^\n]*In 0\.4\.1 the runner could not finish shaping/);
  assert.match(status ?? "", /\| Reference runner \|[^\n]*leaves its pull request in draft/);
  assert.match(status ?? "", /\| Core and runner release pair \| Core and runner 0\.4\.8 are published on npm\.[^\n]*\| 0\.4\.8 \|/);
  assert.doesNotMatch(status ?? "", /0\.4\.8 branch/);
  assert.doesNotMatch(work ?? "", /\*\*0\.4\.0\.\*\*/);
  for (const text of quick) {
    assert.doesNotMatch(text, /ship(?:s)? in\s+0\.4\.0/);
    assert.doesNotMatch(text, /approval gates/);
  }
});
