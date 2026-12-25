import picomatch from "picomatch";

/** Paths every project protects, before its own `protect` list. */
export const defaultProtected = [
  "tenet.yaml", "factory.yaml", "tenet.lock", "CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS",
  ".github/workflows/tenet.yml", ".github/workflows/tenet-tests.yml", ".github/workflows/tenet-decision-capture.yml",
];

/** The one matcher for protected files, shared by the recorder and readiness. */
export function protectedMatchers(workflowFiles: readonly string[], protect: readonly string[] = []) {
  return [...new Set([...defaultProtected, ...workflowFiles, ...protect])].map((glob) => picomatch(glob, { dot: true }));
}
