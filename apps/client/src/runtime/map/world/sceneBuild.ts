/** A checkpoint is a safe place to let the browser service the menu. */
export type BuildSteps<T> = Generator<void, T>;

/** Map tools and synchronous rebuilds consume exactly the same operations. */
export function buildNow<T>(steps: BuildSteps<T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export function yieldForInput(): Promise<void> {
  // A chain of boosted scheduler.yield continuations can starve ordinary
  // events such as nameplate decoding. Rejoin the regular queue each time.
  const scheduler = (globalThis as { scheduler?: { postTask?: (task: () => void) => Promise<void> } }).scheduler;
  return scheduler?.postTask?.(() => {}) ?? new Promise(resolve => setTimeout(resolve, 0));
}

// Microtasks don't let the browser paint or process keystrokes. Return to
// the task queue only when the current slice has used its main-thread budget.
export async function buildInSlices<T>(steps: BuildSteps<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  let sliceStart = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() - sliceStart >= 8) {
      await yieldForInput();
      signal?.throwIfAborted();
      sliceStart = performance.now();
    }
  }
}
