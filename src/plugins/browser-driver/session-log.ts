// What every browser driver of the UI audit loop keeps between two calls of a session (issue #3232 parts 7 and 8, design.md
// "UI audit loop"): the console and page errors and the failed requests since the call before, each clipped and bounded as
// a UI observation's are, and the fixed text a fill types.

/** The text a fill types: harmless, and plainly the audit's. */
export const FILL_TEXT = 'hopper ui audit';
const MAX_ERRORS = 100, MAX_FAILED = 200, MAX_TEXT = 2000;

export const clip = (s: string): string => s.slice(0, MAX_TEXT);

export interface SessionLog {
  error(text: string): void;
  fail(url: string, status: number): void;
  /** The errors and failed requests kept since the last take, and none kept after. */
  take(): { consoleErrors: string[]; failedRequests: { url: string; status: number }[] };
}

export function sessionLog(): SessionLog {
  let errors: string[] = [];
  let failed: { url: string; status: number }[] = [];
  return {
    error(text) { if (errors.length < MAX_ERRORS) errors.push(clip(text)); },
    fail(url, status) { if (failed.length < MAX_FAILED) failed.push({ url: clip(url), status }); },
    take() {
      const r = { consoleErrors: errors, failedRequests: failed };
      errors = [];
      failed = [];
      return r;
    },
  };
}
