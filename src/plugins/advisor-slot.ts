// The advisor role's slots (issue #3293, design.md "The advisor role"): 0..n advisor plugin instances, following the plugins
// config live (issue #356), each named after its instance; the built-in `designer` unless the plugins config names others.
// One that cannot run is shown with its reason; never a boot failure. An advisor fails open: an advisor that cannot run, throws,
// answers out of bounds or does not answer in `REVIEW_TIMEOUT_MS` gives no finding and a problem for its caller's log, and
// the others answer on. Nothing waits on an advisor.
import { advisorPersonaProblem, advisorReviewProblem, reviews, type Advisor, type AdvisorPass, type AdvisorReview, type AdvisorSubject } from '../domain/plugin-advisors.ts';
import type { InstanceSpec } from '../domain/types.ts';
import type { SlotDeps } from './router-slot.ts';
import { buildOne, followSpecs, type Built } from './source-slots.ts';

/** How long one advisor may take to review one subject. */
export const REVIEW_TIMEOUT_MS = 30_000;

/** The advisors as the plugins config names them now; one no longer named is dropped. */
export function applyAdvisorSpecs(slot: { built?: Built<Advisor>[] }, specs: InstanceSpec[], deps: SlotDeps): Promise<boolean> {
  return followSpecs(slot, specs, {
    label: 'advisor', logger: deps.logger,
    build: async (spec) => {
      const b = await buildOne('advisor', spec, deps);
      return b.instance ? { ...b, instance: Object.create(b.instance, { name: { value: b.spec.name, enumerable: true } }) as Advisor } : b;
    },
  });
}

async function timed(a: Advisor, subject: AdvisorSubject, timeoutMs: number): Promise<AdvisorReview> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`did not answer in ${Math.round(timeoutMs / 1000)} s`), { late: true })), timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([a.review(subject), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `subject` through each advisor that reviews its kind, in config order; only those `names` names, when given. An advisor
 * that cannot run is a problem only when `names` asks for it by name. One that finds nothing gives no answer.
 */
export async function askThrough(built: Built<Advisor>[], subject: AdvisorSubject, names?: readonly string[], timeoutMs = REVIEW_TIMEOUT_MS): Promise<AdvisorPass> {
  const pass: AdvisorPass = { answers: [], problems: [] };
  for (const b of built) {
    const name = b.spec.name;
    if (names && !names.includes(name)) continue;
    if (!b.instance) { if (names) pass.problems.push(`advisor ${name} cannot run: ${b.reason}`); continue; }
    if (!reviews(b.instance, subject.kind)) continue;
    const bad = advisorPersonaProblem(b.instance.persona);
    if (bad) { pass.problems.push(`advisor ${name} has ${bad}`); continue; }
    let r: AdvisorReview;
    try { r = await timed(b.instance, subject, timeoutMs); } catch (e) { pass.problems.push(`advisor ${name}${(e as { late?: boolean }).late ? '' : ':'} ${(e as Error).message}`); continue; }
    const problem = advisorReviewProblem(r);
    if (problem) { pass.problems.push(`advisor ${name} answered ${problem}`); continue; }
    if (r.findings.length) pass.answers.push({ advisor: name, persona: b.instance.persona, findings: r.findings });
  }
  return pass;
}
