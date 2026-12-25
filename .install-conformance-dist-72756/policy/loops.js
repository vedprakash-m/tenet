import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { fail } from "../core/output.js";
import { loadKit } from "./kit.js";
function problem(code, words, fix) {
    return fail(code, words, fix);
}
function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
async function stationLoop(policy, station) {
    if (station === "intake") {
        throw problem("TN-USAGE-WORK", "Station intake has no loop to assign.", "Run tenet move --to define, then tenet assign --step shape (shape, review, tests).");
    }
    const kit = await loadKit(policy);
    const filename = path.join(kit.path, "loops", `${station}.yaml`);
    const text = await readFile(filename, "utf8").catch((error) => {
        if (error.code === "ENOENT") {
            throw problem("TN-USAGE-WORK", `Station ${station} has no loop to assign.`, "Move the work to a station with an agent step.");
        }
        throw error;
    });
    const loop = parse(text);
    if (!isObject(loop)) {
        throw problem("TN-SCHEMA", `Loop ${station} is not a mapping.`, "Repair the station loop.");
    }
    return loop;
}
export async function loopStep(policy, station, stepId) {
    const loop = await stationLoop(policy, station);
    const steps = Array.isArray(loop.steps) ? loop.steps : [];
    const step = steps.find((entry) => isObject(entry) && entry.id === stepId);
    if (!step || !isObject(step) || typeof step.kind !== "string") {
        throw problem("TN-USAGE-WORK", `Loop ${station} has no step ${stepId}.`, "Choose an agent step from the work's station loop.");
    }
    return step;
}
export async function firstLoopStep(policy, station, lane) {
    if (station === "intake")
        return undefined;
    let loop;
    try {
        loop = await stationLoop(policy, station);
    }
    catch (error) {
        if (error && typeof error === "object" && "code" in error &&
            error.code === "TN-USAGE-WORK")
            return undefined;
        throw error;
    }
    return (Array.isArray(loop.steps) ? loop.steps : []).find((entry) => isObject(entry) &&
        typeof entry.id === "string" &&
        entry.kind === "agent" &&
        (!Array.isArray(entry.lanes) || entry.lanes.includes(lane ?? "")));
}
export async function agentLoopSteps(policy, station, lane) {
    let loop;
    try {
        loop = await stationLoop(policy, station);
    }
    catch (error) {
        if (error && typeof error === "object" && "code" in error &&
            error.code === "TN-USAGE-WORK")
            return [];
        throw error;
    }
    return (Array.isArray(loop.steps) ? loop.steps : []).flatMap((entry) => isObject(entry) && typeof entry.id === "string" && entry.kind === "agent" &&
        (!Array.isArray(entry.lanes) || entry.lanes.includes(lane ?? ""))
        ? [entry.id] : []);
}
