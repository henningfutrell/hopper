// Workflows from the command line (issue #3217, design.md "Workflows: pipeline and judge-and-verify"): `hopper workflow`
// saves, lists and removes a named definition, begins an instance (of a saved definition or of a file), reads and aborts
// one, changes the workflow setting, and sends a session message — each act the UI's Settings → Workflows does, through
// the same routes.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { OperatorRefusal, usage, type Call } from './cli-operator-call.ts';

export const WORKFLOW_USAGE = `  hopper workflow save <file>                        save the definition in a JSON file as the newest version of its name
  hopper workflow list                               the saved definitions: the newest version of each name
  hopper workflow versions <name>                    every kept version of a saved definition, newest first
  hopper workflow remove <name>                      remove every version of a saved definition
  hopper workflow begin (<name> [--version <v>] | --file <f>) --key <k> [--input <json> | --input-file <f>]
                                                     begin an instance of a saved definition (its newest version, or
                                                     --version) or of the definition in a file; one instance per key
  hopper workflow instances                          the workflow setting, the instances that run and the ones that ended
  hopper workflow show <id>                          one instance: its version, steps, verdicts and outcome
  hopper workflow abort <id> [--reason <text>]       abort an instance: each stage that started is cancelled
  hopper workflow settings [--enabled on|off] [--session-send on|off] [--session-wake on|off]
                                                     change the workflow setting (admin)
  hopper workflow send <job> --key <k> (--text <t> | --text-file <f>) [--generation <n>] [--wake]
                                                     send a session message to a job, once per key`;

const LINE = 'workflow save <file> | list | versions|remove <name> | begin (<name> [--version <v>] | --file <f>) --key <k> [--input <json> | --input-file <f>] | instances | show <id> | abort <id> [--reason <text>] | settings [--enabled on|off] [--session-send on|off] [--session-wake on|off] | send <job> --key <k> (--text <t> | --text-file <f>) [--generation <n>] [--wake]';

const readText = (file: string, option: string): string => {
  try { return readFileSync(file, 'utf8'); } catch (e) { throw new OperatorRefusal(`${option} ${file}: ${(e as Error).message}`); }
};
const jsonOf = (text: string, option: string): unknown => {
  try { return JSON.parse(text); } catch (e) { throw new OperatorRefusal(`${option}: not JSON: ${(e as Error).message}`); }
};
const objectOf = (text: string, option: string): Record<string, unknown> => {
  const v = jsonOf(text, option);
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new OperatorRefusal(`${option}: a JSON object`);
  return v as Record<string, unknown>;
};
const onOff = (v: string | undefined, option: string): boolean | undefined => {
  if (v === undefined) return undefined;
  if (v !== 'on' && v !== 'off') throw new OperatorRefusal(`--${option} is on or off, not ${v}`);
  return v === 'on';
};
const at = (id: string): string => encodeURIComponent(id);

const OPTIONS = {
  version: { type: 'string' }, file: { type: 'string' }, key: { type: 'string' }, input: { type: 'string' }, 'input-file': { type: 'string' },
  reason: { type: 'string' }, enabled: { type: 'string' }, 'session-send': { type: 'string' }, 'session-wake': { type: 'string' },
  text: { type: 'string' }, 'text-file': { type: 'string' }, generation: { type: 'string' }, wake: { type: 'boolean' },
} as const;
type Flag = keyof typeof OPTIONS;
/** The flags each verb takes; any other is the usage. */
const FLAGS: Record<string, Flag[]> = {
  save: [], list: [], versions: [], remove: [], instances: [], show: [],
  begin: ['version', 'file', 'key', 'input', 'input-file'], abort: ['reason'], settings: ['enabled', 'session-send', 'session-wake'],
  send: ['key', 'text', 'text-file', 'generation', 'wake'],
};
/** How many words each verb takes after it. */
const WORDS: Record<string, number[]> = { save: [1], list: [0], versions: [1], remove: [1], instances: [0], show: [1], begin: [0, 1], abort: [1], settings: [0], send: [1] };

/** `hopper workflow …`: the UI call each verb makes. */
export function workflowCall(args: string[]): Call {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: OPTIONS });
  const [verb = '', ...words] = positionals;
  const flags = FLAGS[verb];
  if (!flags || !WORDS[verb]!.includes(words.length) || (Object.keys(values) as Flag[]).some((f) => !flags.includes(f))) throw usage(LINE);
  const [word = ''] = words;
  switch (verb) {
    case 'save': {
      const definition = jsonOf(readText(word, 'save'), 'save');
      return { role: 'operator', path: '/ui/api/workflows/definitions', body: async () => ({ definition }) };
    }
    case 'list': return { role: 'viewer', path: '/api/workflows/definitions' };
    case 'versions': return { role: 'viewer', path: `/api/workflows/definitions/${at(word)}` };
    case 'remove': return { role: 'operator', path: `/ui/api/workflows/definitions/${at(word)}/remove`, body: async () => ({}) };
    case 'instances': return { role: 'viewer', path: '/api/workflows' };
    case 'show': return { role: 'viewer', path: `/api/workflows/${at(word)}` };
    case 'abort': return { role: 'operator', path: `/ui/api/workflows/${at(word)}/abort`, body: async () => (values.reason ? { reason: values.reason } : {}) };
    case 'begin': {
      if (!values.key || (words.length === 1) === (values.file !== undefined) || (values.version !== undefined && words.length === 0) || (values.input !== undefined && values['input-file'] !== undefined)) throw usage(LINE);
      const text = values.input ?? (values['input-file'] === undefined ? undefined : readText(values['input-file'], '--input-file'));
      const input = text === undefined ? undefined : objectOf(text, values.input !== undefined ? '--input' : '--input-file');
      const definition = values.file === undefined ? undefined : jsonOf(readText(values.file, '--file'), '--file');
      return { role: 'operator', path: '/ui/api/workflows', body: async () => ({
        ...(definition !== undefined ? { definition } : { workflow: { name: word, ...(values.version ? { version: values.version } : {}) } }),
        key: values.key, ...(input ? { input } : {}),
      }) };
    }
    case 'settings': {
      const body = { enabled: onOff(values.enabled, 'enabled'), sessionSend: onOff(values['session-send'], 'session-send'), sessionWake: onOff(values['session-wake'], 'session-wake') };
      const named = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
      return Object.keys(named).length === 0
        ? { role: 'viewer', path: '/api/workflows', pick: (v) => (v as { settings: unknown }).settings }
        : { role: 'admin', path: '/ui/api/workflows/settings', body: async () => named };
    }
    default: {
      if (!values.key || (values.text === undefined) === (values['text-file'] === undefined)) throw usage(LINE);
      const generation = values.generation === undefined ? undefined : Number(values.generation);
      if (generation !== undefined && (!Number.isInteger(generation) || generation < 0)) throw new OperatorRefusal(`--generation is a whole number, 0 or more, not ${values.generation}`);
      const text = values.text ?? readText(values['text-file']!, '--text-file');
      return { role: 'operator', path: '/ui/api/session-send', body: async () => ({
        to: word, key: values.key, text, ...(generation !== undefined ? { generation } : {}), ...(values.wake ? { wake: true } : {}),
      }) };
    }
  }
}
