/** How `ci.test_workflow` names a workflow: one rule for the recorder and for readiness. */

/**
 * Whether a run belongs to the configured test workflow. `ci.test_workflow` may name the
 * workflow (`Tenet tests`) or its file (`.github/workflows/tenet-tests.yml`, or the bare
 * `tenet-tests.yml`); `tenet init` writes the file path. A configured file matches only the
 * run's file, never its name, so another workflow cannot claim the file path as its name.
 */
export function matchesWorkflow(run: { workflow: string; path?: string }, configured: string): boolean {
  const file = configuredWorkflowFile(configured);
  return file === undefined ? run.workflow === configured : run.path === file;
}

/** The workflow file `ci.test_workflow` names, or undefined when it names the workflow instead. */
export function configuredWorkflowFile(configured: string): string | undefined {
  if (!/\.ya?ml$/.test(configured)) return undefined;
  return configured.startsWith(".github/") ? configured : `.github/workflows/${configured}`;
}
