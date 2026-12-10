// UI-side timeout wrapper for pairings AI calls. See pairingsGeneration.ts
// for the in-flight dedupe it clears on timeout.

const PAIRINGS_TIMEOUT_MS = 45000;

// UI-side timeout for pairings calls. A hung AI call has no real
// cancellation path, so this races the real promise against a timer; on
// timeout it also clears pairingsGeneration.ts's in-flight dedupe entry so a
// subsequent call (e.g. Try again) starts a fresh attempt instead of
// awaiting the same stuck promise forever.
export function withPairingsTimeout<T>(promise: Promise<T>, onTimeout: () => void, ms: number = PAIRINGS_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error("Pairings request timed out"));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
