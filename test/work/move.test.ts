import assert from "node:assert/strict";
import { readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { workMove } from "../../dist/work/records.js";
import { tmpRepo } from "../helpers/tmpRepo.ts";

async function packetRepository() {
  const repo = await tmpRepo("work-move");
  await repo.write("tenet.yaml", [
    "standard: 0.1.0-alpha.0",
    "level: observe",
    "paths: {records: tenet}",
    "owners: [{id: owner, name: Owner, roles: [owner]}]",
    "",
  ].join("\n"));
  await repo.write("tenet/packets/CP-1234-test/packet.yaml", [
    "id: CP-1234",
    'title: "Test work"',
    "type: feature",
    "lane: careful",
    "stage: triage",
    "status: parked",
    "history:",
    '  - {at: 2026-12-01T00:00Z, to: intake, by: Owner}',
    "  - {at: 2026-12-01T00:01Z, from: intake, to: triage, by: Owner}",
    "",
  ].join("\n"));
  repo.git(["add", "."]);
  repo.git(["commit", "--quiet", "-m", "fixture"]);
  return repo;
}

test("move activates a packet and appends one event", async () => {
  const repo = await packetRepository();
  try {
    const moved = await workMove("CP-1234", "active", "Owner approved", {
      cwd: repo.path,
      now: () => new Date("2026-12-11T10:00:00Z"),
    });
    assert.equal(moved.findings.length, 0);
    assert.equal(moved.result.work?.status, "active");
    assert.equal(moved.result.events.length, 1);

    const packetPath = "tenet/packets/CP-1234-test/packet.yaml";
    const packet = parse(await readFile(path.join(repo.path, packetPath), "utf8")) as {
      status: string;
      history: Array<{ to: string; reason?: string }>;
    };
    assert.equal(packet.status, "active");
    assert.deepEqual(packet.history.at(-1), {
      at: "2026-12-11T10:00Z",
      to: "active",
      by: "Tenet Test",
      reason: "Owner approved",
    });
    const eventFiles = await readdir(path.join(repo.path, "tenet/packets/CP-1234-test/events"));
    assert.equal(eventFiles.length, 1);
    const event = JSON.parse(await readFile(
      path.join(repo.path, "tenet/packets/CP-1234-test/events", eventFiles[0] ?? ""),
      "utf8",
    )) as { type: string; prev: string[]; data: { status: string } };
    assert.equal(event.type, "work.status");
    assert.deepEqual(event.prev, []);
    assert.deepEqual(event.data, { status: "active" });
  } finally {
    await repo.cleanup();
  }
});

test("move is idempotent and links a later station event to the status head", async () => {
  const repo = await packetRepository();
  try {
    const now = new Date("2026-12-11T10:00:00Z");
    const first = await workMove("CP-1234", "active", "Owner approved", {
      cwd: repo.path, now: () => now,
    });
    const duplicate = await workMove("CP-1234", "active", "Owner approved", {
      cwd: repo.path, now: () => now,
    });
    assert.deepEqual(duplicate.result.events, []);
    assert.equal(duplicate.findings[0]?.code, "TN-WORK-DUPLICATE");
    assert.equal(duplicate.findings[0]?.severity, "warning");

    const second = await workMove("CP-1234", "build", "ready", {
      cwd: repo.path, now: () => now,
    });
    assert.equal(second.result.work?.station, "build");
    const eventFiles = await readdir(path.join(repo.path, "tenet/packets/CP-1234-test/events"));
    const events = await Promise.all(eventFiles.map(async (filename) =>
      JSON.parse(await readFile(path.join(
        repo.path,
        "tenet/packets/CP-1234-test/events",
        filename,
      ), "utf8")) as { id: string; prev: string[]; type: string }));
    assert.equal(events.length, 2);
    const moved = events.find((event) => event.type === "work.moved");
    assert.equal(moved?.prev[0], first.result.events[0]);
  } finally {
    await repo.cleanup();
  }
});

test("move recognizes the normal intake to define transition", async () => {
  const repo = await packetRepository();
  try {
    await repo.write("tenet/packets/CP-1234-test/packet.yaml", [
      "id: CP-1234",
      'title: "Test work"',
      "type: feature",
      "lane: careful",
      "stage: intake",
      "status: active",
      "history: [{at: 2026-12-01T00:00Z, to: intake, by: Owner}]",
      "",
    ].join("\n"));
    const moved = await workMove("CP-1234", "define", "ready to shape", { cwd: repo.path });
    assert.equal(moved.result.work?.station, "define");
    assert.equal(moved.result.events.length, 1);
  } finally {
    await repo.cleanup();
  }
});

test("local move refuses forge-owned edges only while a pull request owns them", async () => {
  const repo = await packetRepository();
  try {
    await repo.write("tenet/packets/CP-1234-test/packet.yaml", [
      "id: CP-1234",
      'title: "Test work"',
      "type: feature",
      "lane: careful",
      "stage: define",
      "status: active",
      "history: [{at: 2026-12-01T00:00Z, to: define, by: Owner}]",
      "",
    ].join("\n"));
    const prEvent = "01JDF000000000000000000031";
    await repo.write(`tenet/packets/CP-1234-test/events/${prEvent}.json`, JSON.stringify({
      id: prEvent,
      prev: [],
      type: "work.changed",
      work: "CP-1234",
      by: "Owner",
      data: { pull_request: 123 },
    }));
    await assert.rejects(
      workMove("CP-1234", "build", "ready", { cwd: repo.path }),
      (error: unknown) => (error as { code?: string }).code === "TN-WORK-EDGE",
    );
    await repo.write("tenet/packets/CP-1234-test/packet.yaml", [
      "id: CP-1234",
      'title: "Off-forge work"',
      "type: feature",
      "lane: careful",
      "stage: define",
      "status: active",
      "history: [{at: 2026-12-01T00:00Z, to: define, by: Owner}]",
      "",
    ].join("\n"));
    await rm(path.join(repo.path, `tenet/packets/CP-1234-test/events/${prEvent}.json`));
    const moved = await workMove("CP-1234", "build", "ready", { cwd: repo.path });
    assert.equal(moved.result.work?.station, "build");
  } finally {
    await repo.cleanup();
  }
});
