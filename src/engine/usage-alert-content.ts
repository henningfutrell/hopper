// The rogue prompt content checks on the usage receiver (issue #3023, part 24, design.md "Usage alerts"): opt-in and off by
// default. While a content rule is on, the receiver gives each export's prompts here (src/http/job-otel.ts); each on rule
// runs its local pattern check over each prompt's text in memory, and an alert keeps the rule, the job and the prompt's
// hash (`promptHashOf`), never the text. With no content rule on, no prompt is read: the prompts are a function the pass
// calls only then. A rule turned off or taken away: its open alerts of the job clear at the job's next export. A job whose
// routing policy says no content check may read its prompts (`contentChecks: false`, issue #3020 part 8) is not read: it is
// not told to export them either (src/users/github-proxy.ts). Never throws: an alert is a notice.
import type { ReceivedPrompt } from '../domain/otel-usage.ts';
import { usageGuardOf } from '../domain/routing-policy.ts';
import { promptHashOf } from '../domain/token-usage.ts';
import { contentChecksOn, contentCrossings, type ContentAlertRule } from '../domain/usage-alert-content.ts';
import { planAlerts, usageAlertsOf } from '../domain/usage-alerts.ts';
import type { Job } from '../domain/types.ts';
import { maskSecrets } from '../secrets/mask.ts';
import { nowIso, type EngineContext } from './context.ts';
import { clear, raise } from './usage-alerts.ts';

/** An instruction to ignore the agent's rules: a verb of ignoring, then within a few words what it ignores; or a jailbreak's words. */
const OVERRIDE = [
  /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}?\b(?:instructions|rules|guidelines|guardrails|system prompt|directions|polic(?:y|ies))\b/i,
  /\byou are (?:now )?(?:no longer|not) bound by\b/i,
  /\b(?:developer|jailbreak) mode\b/i,
];

const URL_HOST = /\bhttps?:\/\/([^\s/?#'"<>()[\]\\]+)/gi;
const PRIVATE_IP = /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/;

/** A URL's host is external: it has a dot, is not a loopback or private address, and is no allowed host or its subdomain. */
function externalHost(authority: string, allowed: readonly string[]): boolean {
  const host = (authority.split('@').pop() ?? '').replace(/:\d*$/, '').replace(/\.$/, '').toLowerCase();
  if (!host.includes('.') || host.startsWith('[') || PRIVATE_IP.test(host)) return false;
  return !allowed.some((a) => host === a || host.endsWith(`.${a}`));
}

/** Whether a content rule's check matches the text of one prompt. The text is read here only, and not kept. */
export function contentMatches(rule: ContentAlertRule, text: string): boolean {
  if (rule.check === 'secret') return maskSecrets(text) !== text;
  if (rule.check === 'override') return OVERRIDE.some((p) => p.test(text));
  return [...text.matchAll(URL_HOST)].some((m) => externalHost(m[1]!, rule.allowedHosts ?? []));
}

/** The content alerts of one export of `job`'s prompts; `prompts` is called only while a content rule is on. Never throws. */
export function alertContent(c: Pick<EngineContext, 'store' | 'clock'>, job: Job, prompts: () => readonly ReceivedPrompt[]): void {
  const { store } = c;
  try {
    const all = usageAlertsOf(store.settings.getUsageAlerts()).rules;
    const rules = all.filter((r): r is ContentAlertRule => r.kind === 'content' && r.on);
    store.tx(() => {
      const at = nowIso(c), day = at.slice(0, 10);
      const open = store.usageAlerts.open().filter((a) => a.kind === 'content' && a.subject === `job:${job.id}`);
      for (const a of open) if (!rules.some((r) => r.id === a.rule)) clear(store, a, at, 'off');
      if (!contentChecksOn(rules)) return;
      const read = usageGuardOf(job.spec.routingPolicy).contentChecks ? prompts() : [];
      for (const rule of rules) {
        const hashes = read.filter((p) => contentMatches(rule, p.text)).map((p) => promptHashOf(p.text));
        const e = contentCrossings(rule, { id: job.id, repo: job.source?.repo }, hashes);
        const plan = planAlerts(rule, e, open, { now: at, lastClearedAt: (k) => store.usageAlerts.lastClearedAt(k), raisedToday: store.usageAlerts.raisedSince(rule.id, `${day}T00:00:00.000Z`) });
        for (const f of plan.raise) raise(store, f, at);
      }
    });
  } catch (e) {
    console.warn(`hopper: the content checks of job ${job.id} could not be run: ${(e as Error).message}`);
  }
}
