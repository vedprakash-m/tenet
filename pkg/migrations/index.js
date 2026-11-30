import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { jcs } from "../../dist/core/hash.js";

const released = JSON.parse(readFileSync(new URL("../../kit/schemas/packet.json", import.meta.url), "utf8"));
const { history: legacyHistory, ...packetFields } = released.properties;
const workSchema = JSON.parse(readFileSync(new URL("../../kit/schemas/work.json", import.meta.url), "utf8"));
const { $defs: legacyDefinitions } = released;
const legacyRow = legacyDefinitions[legacyHistory.items.$ref.split("/").at(-1)];
const hold = new Set(legacyRow.properties.to.anyOf[1].enum);
const releasedTypes = new Set(packetFields.type.enum);
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const names = [
  "lane", "priority", "due", "levels", "serves", "implements", "milestone", "source",
  "blocked_by", "unblocks", "candidate", "appetite", "spent", "owner_role", "claimed_by",
];

const ajv = new Ajv2020({ allErrors: true, strictTypes: false });
addFormats(ajv);
const validatePacket = ajv.compile({
  type: "object",
  $defs: legacyDefinitions,
  properties: { ...packetFields, parent_campaign: workSchema.properties.parent_campaign },
  additionalProperties: false,
  patternProperties: released.patternProperties,
});
const validateRow = ajv.compile({
  ...legacyRow,
  patternProperties: released.patternProperties,
  $defs: legacyDefinitions,
  properties: {
    ...legacyRow.properties,
    at: { type: "string" },
    by: { type: "string", minLength: 1 },
    skipped: {
      type: "array",
      items: { enum: [...legacyDefinitions.station.enum, "define"] },
    },
  },
});

function pointer(error) {
  const field = error.params.missingProperty ?? error.params.additionalProperty;
  return typeof field === "string"
    ? error.instancePath + "/" + field.replaceAll("~", "~0").replaceAll("/", "~1")
    : error.instancePath;
}

function wholeSecond(value) {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/^(\d{4}-\d\d-\d\dT\d\d:\d\d)Z$/, "$1:00Z");
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(normalized)) return null;
  const millis = Date.parse(normalized);
  if (!Number.isSafeInteger(millis) || millis < 0 || millis >= 2 ** 48) return null;
  return new Date(millis).toISOString() === normalized.replace("Z", ".000Z") ? { normalized, millis } : null;
}

function base32(number, length) {
  let encoded = "";
  for (let i = 0; i < length; i += 1) {
    encoded = alphabet[Number(number & 31n)] + encoded;
    number >>= 5n;
  }
  return encoded;
}

function deterministicUlid(millis, hashInput) {
  const suffix = createHash("sha256").update(hashInput, "utf8").digest("hex").slice(0, 20);
  return base32(BigInt(millis), 10) + base32(BigInt("0x" + suffix), 16);
}

function snapshot(value, seen = new WeakMap()) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  const copy = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(copy, key, { value: snapshot(item, seen), enumerable: true });
  }
  if (Array.isArray(value)) copy.length = value.length;
  return Object.freeze(copy);
}

export function migratePacket(old, { sourcePath, workTypes }) {
  const errors = new Set();
  const warnings = new Set();
  const result = (work, events) => {
    const schema = "legacy-packet";
    const problems = [...new Set([...errors, ...warnings])].sort().map((at) => errors.has(at)
      ? {
        code: "TN-SCHEMA", severity: "error", rule: null, file: sourcePath, line: null,
        message: "File " + sourcePath + " failed " + schema + " schema validation at " + at + ".",
        fix: "Update " + sourcePath + " at " + at + " to match the " + schema + " schema.",
      }
      : {
        code: "TN-MIG-LEGACY", severity: "warning", rule: null, file: sourcePath, line: null,
        message: "File " + sourcePath + " kept the legacy value at " + at + " only in the import snapshot.",
        fix: "Use a supported value at " + at + " in " + sourcePath + " if it should appear in imported work or events.",
      });
    return { work, events, problems };
  };

  if (!old || typeof old !== "object" || Array.isArray(old)) {
    errors.add("");
    return result(null, []);
  }
  // Inspect the packet envelope separately so a bad later row cannot block other rows.
  const { history, ...envelope } = old;
  validatePacket(envelope);
  const invalidFields = new Set();
  for (const error of validatePacket.errors ?? []) {
    if (error.keyword === "anyOf") continue;
    const at = pointer(error);
    invalidFields.add(at.slice(1).split("/")[0]);
    if (at === "/id" || at === "/title") errors.add(at);
    else warnings.add(at);
  }
  for (const key of ["id", "title", "type"]) {
    if (!Object.hasOwn(envelope, key)) errors.add("/" + key);
  }
  if (!Array.isArray(history) || history.length === 0) {
    errors.add("/history");
    return result(null, []);
  }

  const captured = snapshot(old);
  const events = [];
  let work = null;
  for (let index = 0; index < history.length; index += 1) {
    const entry = history[index];
    const root = "/history/" + index;
    const rowErrors = new Set();
    if (!validateRow(entry)) {
      for (const error of validateRow.errors ?? []) {
        if (error.keyword !== "anyOf") rowErrors.add(root + pointer(error));
      }
    }
    const at = wholeSecond(entry?.at);
    if (!at && entry && typeof entry === "object") rowErrors.add(root + "/at");
    if (index === 0 && hold.has(entry?.to)) rowErrors.add(root + "/to");

    let hashInput;
    try {
      hashInput = jcs({ work: envelope.id, index, entry });
    } catch {
      if (rowErrors.size === 0) rowErrors.add(root);
    }
    // For an invalid identity still collect known creation findings, then stop.
    if (index === 0 && (errors.size > 0 || rowErrors.size > 0)) {
      for (const at of rowErrors) errors.add(at);
      return result(null, []);
    }
    if (rowErrors.size > 0) {
      for (const at of rowErrors) errors.add(at);
      continue;
    }

    const data = { "x-legacy-entry": captured.history[index] };
    let type;
    if (index === 0) {
      const alias = envelope.id;
      const workType = workTypes.includes(envelope.type) ? envelope.type : null;
      const packetType = releasedTypes.has(envelope.type) ? envelope.type : null;
      if (workType === null || packetType === null) warnings.add("/type");
      const identity = {
        alias, ulid: deterministicUlid(at.millis, "tenet:work:" + alias), title: envelope.title,
        type: packetType, work_type: workType, created: at.normalized,
        ...(Object.hasOwn(envelope, "parent_campaign") && !invalidFields.has("parent_campaign")
          ? { parent_campaign: captured.parent_campaign } : {}),
      };
      work = { schema_version: 1, ...identity, "x-legacy-packet": captured };
      for (const key of names) {
        if (Object.hasOwn(envelope, key) && !invalidFields.has(key)) work[key] = captured[key];
      }
      for (const [key, value] of Object.entries(identity)) {
        if (value !== null) data[key] = value;
      }
      data.station = entry.to;
      type = "work.created";
    } else if (hold.has(entry.to)) {
      data.status = entry.to;
      type = "work.status";
    } else {
      data.station = entry.to;
      type = "work.moved";
    }
    const prior = events.at(-1);
    events.push({
      id: deterministicUlid(at.millis, hashInput), prev: prior ? [prior.id] : [],
      type, work: envelope.id, time: at.normalized, by: entry.by, data,
    });
  }
  return result(work, events);
}
