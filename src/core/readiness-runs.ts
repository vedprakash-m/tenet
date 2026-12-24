export type TestRun = {
  run_id: string;
  attempt: number;
  commit: string;
  started_at: string;
  completed_at: string;
  result: string;
};

export type TestRuns = {
  repository: string;
  window: { from: string; to: string };
  /** True only when the list has every completed test attempt in this window. */
  complete: boolean;
  runs: TestRun[];
};
