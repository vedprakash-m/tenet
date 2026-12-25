// The only differences from the recorded expectations that compare.mjs lets pass.
// These two counters can only be measured by an implementation that reads through Git.
export const KNOWN = { 'events/p10-read-events-batched-git-revision': ['batched_blob_reads', 'per_event_subprocesses'] };

/** True when one case's comparison differs from its expectation in any way that is not listed above. */
export const unexpected = (name, { wrong, missing }) =>
  wrong.length > 0 || missing.some((m) => !(KNOWN[name] ?? []).includes(m));
