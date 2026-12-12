export function retryOnce(run) {
  return run().catch(() => run());
}
