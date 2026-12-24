import { sha256 } from "../core/hash.js";
import type { BundleData } from "./bundle.js";
import type { WorkflowRun } from "./forge.js";
import { validCandidateId } from "./attest.js";

export class MergeGroupRefusal extends Error {}

const ref = (value: unknown): value is string =>
  typeof value === "string" && /^refs\/[A-Za-z0-9._/-]+$/.test(value);

export function mergeGroupWork(id: string): string {
  return `candidate-${sha256(id)}`;
}

export function mergeGroupBase(bundles: BundleData[], run: WorkflowRun): string {
  const first = bundles[0]?.bundle;
  if (!first || first["x-repository"] !== run.repository || first.run.id !== run.id || first.run.workflow !== run.workflow ||
    first.run.attempt > run.attempt || first.tested.kind !== "merge-candidate" || !validCandidateId(Reflect.get(first, "x-candidate-id")) ||
    !ref(Reflect.get(first, "x-candidate-ref"))) {
    throw new MergeGroupRefusal("merge-queue candidate binding unavailable; re-run the test workflow");
  }
  const members = Reflect.get(first, "x-member-work");
  if (!Array.isArray(members) || !members.length || !members.every((item) => typeof item === "string" && /^pr-[1-9]\d*$/.test(item))) {
    throw new MergeGroupRefusal("merge-queue candidate members unavailable; re-run the test workflow");
  }
  const id = Reflect.get(first, "x-candidate-id");
  const candidateRef = Reflect.get(first, "x-candidate-ref");
  const base = first.tested.base;
  if (!/^[a-f0-9]{40,64}$/.test(base) || first.tested.commit !== run.head || first.tested.head !== run.head) {
    throw new MergeGroupRefusal("merge-queue candidate revision does not match the workflow run; re-run the test workflow");
  }
  for (const { bundle } of bundles) {
    if (bundle["x-repository"] !== run.repository || bundle.run.id !== run.id || bundle.run.workflow !== run.workflow ||
      bundle.run.attempt > run.attempt || bundle.tested.kind !== "merge-candidate" || bundle.tested.base !== base || bundle.tested.commit !== run.head ||
      bundle.tested.head !== run.head || Reflect.get(bundle, "x-candidate-id") !== id ||
      Reflect.get(bundle, "x-candidate-ref") !== candidateRef ||
      JSON.stringify(Reflect.get(bundle, "x-member-work")) !== JSON.stringify(members)) {
      throw new MergeGroupRefusal("merge-queue candidate binding differs across test bundles; re-run the test workflow");
    }
  }
  return base;
}
