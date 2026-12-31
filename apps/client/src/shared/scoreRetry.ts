// A short connection loss can waste every retry before the device reconnects.
// Always honor server backoff first. An offline hint can be stale, so it may
// delay an existing finish retry but must never cancel it or create a new one.
export async function waitForScoreRetry(minimumMs: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, minimumMs));
  if (typeof window === "undefined" || window.navigator.onLine !== false) return;
  await new Promise<void>(resolve => {
    const resume = () => {
      clearTimeout(deadline);
      window.removeEventListener("online", resume);
      resolve();
    };
    const deadline = setTimeout(resume, 30_000);
    window.addEventListener("online", resume);
  });
}
