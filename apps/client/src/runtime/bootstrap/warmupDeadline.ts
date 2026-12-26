/** Timed-out speculative work retains ownership of any result it finishes later. */
export async function waitForWarmupBeforeDeadline<T>(
  pending: Promise<T>,
  timeoutMs: number,
  onLateResult?: (result: T) => void,
): Promise<T | null> {
  let expired = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const observed = pending.then((result) => {
    if (expired) {
      onLateResult?.(result);
      return null;
    }
    return result;
  });
  try {
    return await Promise.race([
      observed,
      new Promise<null>((resolve) => {
        timeoutId = setTimeout(() => {
          expired = true;
          resolve(null);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Stop waiting immediately on a mode switch, context loss or startup timeout.
 * A loader that cannot cancel must still relinquish any late resources. */
export function waitForStartup<T>(
  pending: Promise<T>,
  signal: AbortSignal,
  releaseLate?: (result: T) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    pending.then((result) => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) releaseLate?.(result);
      else resolve(result);
    }, (error) => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}
