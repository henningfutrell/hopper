// Quiet hours of a usage alert rule (issue #3023, part 8, design.md "Usage alerts"): the hours of each day, from `from` up to
// `to` (HH:MM) in the IANA time zone `timeZone`, in which an alert the rule raises is still kept, listed in Needs you and
// sent to webhooks, but marked `quiet`, so the outbound channels (the Grok Bot routine) do not send it. A window whose `to`
// is before its `from` passes midnight. The time zone is read by Node's own Intl. Pure.

/** A rule's quiet hours. */
export interface QuietHours { from: string; to: string; timeZone: string }

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** What is wrong with quiet hours, or undefined. */
export function quietHoursProblem(q: QuietHours): string | undefined {
  if (!HHMM.test(q.from) || !HHMM.test(q.to)) return 'quiet hours: from and to are times HH:MM, 00:00 to 23:59';
  if (q.from === q.to) return 'quiet hours: from and to differ';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: q.timeZone });
  } catch {
    return `quiet hours: the time zone ${JSON.stringify(q.timeZone)} is not known`;
  }
  return undefined;
}

/** The minute of the day of `at` in a time zone. */
function minuteIn(timeZone: string, at: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(at));
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return n('hour') * 60 + n('minute');
}

/** Whether `at` is in the quiet hours: at `from` or after, and before `to`. */
export function inQuietHours(q: QuietHours, at: string): boolean {
  const m = minuteIn(q.timeZone, at), from = minutesOf(q.from), to = minutesOf(q.to);
  return from < to ? m >= from && m < to : m >= from || m < to;
}
