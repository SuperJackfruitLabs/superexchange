/**
 * A request's budget, on a timer of our own. Not `AbortSignal.timeout`: on Bun 1.2.8 it fires late,
 * or not at all, when nothing else holds the event loop (`calls/hub.ts` found it first), so a peer
 * that never answers would hold board chat's one queue, and every post and answer behind it.
 */

/**
 * Run `work` with a signal that aborts after `ms`. Read the response's body inside `work`, so the
 * budget covers it too.
 */
export async function within<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
