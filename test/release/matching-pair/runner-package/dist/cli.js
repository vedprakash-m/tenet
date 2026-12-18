#!/usr/bin/env node

import { readFileSync } from "node:fs";

if (process.argv.includes("--version")) {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  console.log(manifest.version);
} else {
  console.log("fake runner package");
}
