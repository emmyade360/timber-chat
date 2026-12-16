// The backend runs on a free server that sleeps when nobody is chatting and takes
// up to a minute to wake. Sign-in keeps asking, waiting a little longer each time.

/** Seconds to wait before each try. Nine tries, about 90 seconds with timeouts. */
export const WAKE_DELAYS = [0, 3, 4, 6, 8, 10, 12, 15, 17];

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
    if (signal?.aborted) finish();
  });

/**
 * Resolves true as soon as the server answers, false after the last try.
 * `onAttempt(n, total)` fires before each try, for the "attempt 4 of 9" line.
 */
export async function wakeServer(api, { onAttempt, signal, delays = WAKE_DELAYS, timeout = 8000 } = {}) {
  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    if (delays[attempt]) await sleep(delays[attempt] * 1000, signal);
    if (signal?.aborted) return false;
    onAttempt?.(attempt + 1, delays.length);
    if (await api.health(timeout, signal)) return !signal?.aborted;
  }
  return false;
}
