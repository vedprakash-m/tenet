import { readFile, readdir } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { parseDocument } from "yaml";
import { confine } from "../core/fs.js";
import { fail } from "../core/output.js";
import { campaignConfig, type CampaignConfig } from "../verify/campaign-record.js";
import { campaignHalted, campaignRow, snapshotTargets, type CampaignChild, type CampaignRow } from "../views/campaign.js";

const packetId = /^(?:CP-(?:\d{4}|[0-9A-HJKMNP-TV-Z]{6,52}))$/;
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

async function packets(cwd: string, records: string): Promise<string> {
  const root = records.replaceAll("\\", "/").replace(/\/+$/, "");
  return confine(root === "." ? "packets" : `${root}/packets`, cwd);
}

async function packetData(directory: string): Promise<Record<string, unknown> | undefined> {
  try {
    const contents = await readFile(path.join(directory, "packet.yaml"), "utf8");
    const document = parseDocument(contents, { merge: false, uniqueKeys: true });
    return document.errors.length ? undefined : object(document.toJS({ maxAliasCount: 100 }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function localCampaign(cwd: string, records: string, parent: string): Promise<CampaignConfig | undefined> {
  if (!packetId.test(parent)) return undefined;
  const root = await packets(cwd, records);
  let entries: Dirent[];
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const folders = entries.filter((entry) => entry.isDirectory() && (entry.name === parent || entry.name.startsWith(`${parent}-`)));
  const configs: string[] = [];
  for (const folder of folders) {
    const filename = await confine(path.relative(cwd, path.join(root, folder.name, "campaign.yaml")).replaceAll("\\", "/"), cwd);
    try { configs.push(await readFile(filename, "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (!configs.length) return undefined;
  if (configs.length !== 1) throw fail("TN-SCHEMA", `Campaign ${parent} has more than one campaign.yaml.`, "Keep one campaign.yaml beside its packet.");
  return campaignConfig(parent, configs[0] ?? "");
}

function childTarget(packet: Record<string, unknown>, campaign: CampaignConfig): string | undefined {
  const target = packet.campaign_target;
  return typeof target === "string" && target ? target : campaign.targets.length === 1 ? campaign.targets[0] : undefined;
}

async function children(cwd: string, records: string, campaign: CampaignConfig): Promise<CampaignChild[]> {
  const root = await packets(cwd, records);
  const entries = await readdir(root, { withFileTypes: true });
  const result: CampaignChild[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".staging-")) continue;
    const packet = await packetData(path.join(root, entry.name));
    if (!packet || packet["x-parent-campaign"] !== campaign.id || typeof packet.id !== "string") continue;
    const target = childTarget(packet, campaign);
    if (!target) continue;
    const endpoint = packet.endpoint;
    result.push({ work: packet.id, target, verified: endpoint === "checked" || endpoint === "integrated",
      by_hand: packet["x-campaign-by-hand"] === true, failed: packet.status === "cancelled" || endpoint === "blocked" });
  }
  return result;
}

export async function campaignChild(cwd: string, records: string, parent: string, requested?: string):
  Promise<{ campaign: CampaignConfig; target?: string } | undefined> {
  const campaign = await localCampaign(cwd, records, parent);
  if (!campaign) return undefined;
  const target = requested ?? (campaign.targets.length === 1 ? campaign.targets[0] : undefined);
  if (target && !campaign.targets.includes(target)) {
    throw fail("TN-WORK-AUTHORITY", `Target ${target} is outside campaign ${parent}.`, "Choose a target in campaign.yaml.");
  }
  if (target && campaign.excluded.some((item) => item.target === target)) {
    throw fail("TN-WORK-AUTHORITY", `Target ${target} is excluded from campaign ${parent}.`, "Choose a target in campaign.yaml.");
  }
  if (campaignHalted({ id: parent, title: parent, snapshot: snapshotTargets(campaign.targets),
    excluded: campaign.excluded, ...(campaign.stop ? { stop: campaign.stop } : {}), children: await children(cwd, records, campaign) })) {
    throw fail("TN-WORK-AUTHORITY", `Campaign ${parent} is halted; it refuses new children.`, "Ask the Owner to change the campaign stop state.");
  }
  return { campaign, ...(target ? { target } : {}) };
}

export async function localCampaignRows(cwd: string, records: string): Promise<CampaignRow[]> {
  const root = await packets(cwd, records);
  let entries: Dirent[];
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows: CampaignRow[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".staging-")) continue;
    const filename = await confine(path.relative(cwd, path.join(root, entry.name, "campaign.yaml")).replaceAll("\\", "/"), cwd);
    let contents: string;
    try { contents = await readFile(filename, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const packet = await packetData(path.join(root, entry.name));
    if (!packet || typeof packet.id !== "string" || !packetId.test(packet.id)) {
      throw fail("TN-SCHEMA", "A campaign.yaml has no valid packet ID.", "Repair the adjacent packet.yaml, then retry.");
    }
    const campaign = campaignConfig(packet.id, contents);
    rows.push(campaignRow({ id: campaign.id, title: typeof packet.title === "string" ? packet.title : campaign.id,
      snapshot: snapshotTargets(campaign.targets), excluded: campaign.excluded, ...(campaign.stop ? { stop: campaign.stop } : {}),
      children: await children(cwd, records, campaign) }));
  }
  return rows.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}
