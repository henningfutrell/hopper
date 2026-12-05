// A change classifier kept by a plugin (issue #3294 part 7, design.md "The change classifier role"): the
// `change-classifier` role. A change classifier says what kind of change a pull request is (change-kinds.ts) from the files
// it changes and the changed lines of the files it asks for. The built-in classification is the bundled `change-kinds`
// plugin; a change rule's `classifier` names the instance its pull requests go through (absent: `change-kinds`). A
// classifier is synchronous and does no I/O: the hopper reads the lines it asks for. The core guards each answer and fails
// closed: a classifier that is not there, cannot run, throws, answers a promise, no kind or a kind it does not know classifies
// the change as `sensitive`, never lighter than what was proved. A kind the behavior taxonomy leaves out is code. Pure.
import {
  CHANGE_KINDS, classifyChange, contentNeeded, MAX_WHY, ruleKey, type ChangeClass, type ChangedLines, type ChangeKind, type ChangeRule,
} from './change-kinds.ts';

/** A classifier's answer: the change's kind, and why (a few files and the rule each matched). */
export interface ChangeVerdict { kind: ChangeKind; why: string[] }

/** The port of the `change-classifier` role. */
export interface ChangeClassifier {
  /** The changed files whose changed lines it needs; the hopper reads them before `classify`. */
  contentNeeded(rule: ChangeRule, files: string[]): string[];
  /** The kind of a change to `files` (never empty), with `lines` the changed lines of the files `contentNeeded` named. */
  classify(rule: ChangeRule, files: string[], lines: ChangedLines): ChangeVerdict | undefined;
}

/** A classifier as the core calls it: it never throws, and its class carries the rule's key. */
export interface GuardedClassifier {
  contentNeeded(rule: ChangeRule, files: string[]): string[];
  /** Undefined only with no files: no kind, yolo mode decides. */
  classify(rule: ChangeRule, files: string[], lines: ChangedLines): ChangeClass | undefined;
}

/** The bundled classifier's instance and plugin name: the classifier of a change rule that names none. */
export const DEFAULT_CHANGE_CLASSIFIER = 'change-kinds';
/** A change classifier's instance name, as a change rule names it. */
export const CLASSIFIER_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** The longest reason a classification keeps. */
export const MAX_WHY_TEXT = 300;

/** The instance that classifies the pull requests of `rule`. */
export const classifierName = (rule: ChangeRule): string => rule.classifier ?? DEFAULT_CHANGE_CLASSIFIER;

/** The built-in classification (change-kinds.ts), as a classifier. */
export const BUILTIN_CHANGE_CLASSIFIER: ChangeClassifier = {
  contentNeeded,
  classify: (rule, files, lines) => {
    const c = classifyChange(rule, files, lines);
    return c && { kind: c.kind, why: c.why };
  },
};

/** Why `c` is no change classifier the hopper can run; undefined: it is one. */
export function changeClassifierProblem(c: ChangeClassifier): string | undefined {
  return typeof c.contentNeeded !== 'function' || typeof c.classify !== 'function' ? 'it has no contentNeeded or no classify' : undefined;
}

const failed = (rule: ChangeRule, why: string): ChangeClass => ({ kind: 'sensitive', why: [why.slice(0, MAX_WHY_TEXT)], rule: ruleKey(rule) });
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** `answer` checked and bounded as the class of a change; one the hopper cannot use is sensitive. */
function checked(name: string, rule: ChangeRule, answer: unknown): ChangeClass {
  const of = `the change classifier ${name}`;
  if (answer instanceof Promise) { answer.catch(() => undefined); return failed(rule, `${of} answered a promise: a change classifier answers at once`); }
  if (typeof answer !== 'object' || answer === null) return failed(rule, `${of} answered no kind`);
  const { kind, why } = answer as { kind?: unknown; why?: unknown };
  if (!(CHANGE_KINDS as readonly unknown[]).includes(kind)) return failed(rule, `${of} answered ${String(kind)}, no change kind (${CHANGE_KINDS.join(', ')})`);
  if (!Array.isArray(why) || why.some((w) => typeof w !== 'string')) return failed(rule, `${of} answered why that is no list of text`);
  const reasons = (why as string[]).slice(0, MAX_WHY).map((w) => w.slice(0, MAX_WHY_TEXT));
  const k = kind as ChangeKind;
  if (rule.off?.includes(k)) return { kind: 'code', why: reasons.length > 0 ? reasons.map((w) => `${w}; ${k} is off in the behavior taxonomy`.slice(0, MAX_WHY_TEXT)) : [`${k} is off in the behavior taxonomy`], rule: ruleKey(rule) };
  return { kind: k, why: reasons, rule: ruleKey(rule) };
}

/** `c`, the instance `name`, guarded: it never throws, and fails closed. */
export function guardClassifier(name: string, c: ChangeClassifier): GuardedClassifier {
  return {
    contentNeeded(rule, files) {
      try {
        const asked: unknown = c.contentNeeded(rule, files);
        if (asked instanceof Promise) asked.catch(() => undefined);
        return Array.isArray(asked) ? files.filter((f) => asked.includes(f)) : [...files];
      } catch {
        return [...files];
      }
    },
    classify(rule, files, lines) {
      if (files.length === 0) return undefined;
      try {
        return checked(name, rule, c.classify(rule, files, lines));
      } catch (e) {
        return failed(rule, `the change classifier ${name} failed: ${message(e)}`);
      }
    },
  };
}

/** The classifier of a name the hopper cannot run (`problem` says why): it needs no lines, and every change is sensitive. */
export const unavailableClassifier = (_name: string, problem: string): GuardedClassifier => ({
  contentNeeded: () => [],
  classify: (rule, files) => (files.length === 0 ? undefined : failed(rule, problem)),
});

/**
 * The classifier of `rule`, through `lookup` (the plugin host's instances). With none (a source run alone): the built-in
 * classification for `change-kinds`, and any other name fails closed.
 */
export function classifierFor(lookup: ((name: string) => GuardedClassifier) | undefined, rule: ChangeRule): GuardedClassifier {
  const name = classifierName(rule);
  if (lookup) return lookup(name);
  return name === DEFAULT_CHANGE_CLASSIFIER ? guardClassifier(name, BUILTIN_CHANGE_CLASSIFIER) : unavailableClassifier(name, `the change classifier ${name} is no change classifier here`);
}
