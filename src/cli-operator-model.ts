// The model setting from the command line (issue #3500, design.md "The model setting"). `hopper model list` asks the
// machines' agent CLIs live (GET /api/models) and prints what each offers now beside the current choice: it reads no kept
// list, since none is kept. `hopper model set` sets a harness's default, or a repository's override, to a model a machine
// offers now, and `hopper model clear` takes it off — an admin's POST /ui/api/model-settings.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import { MODEL_HARNESSES, type ModelOffer, type ModelSettings } from './domain/model-settings.ts';

export const MODEL_USAGE = `  hopper model list [--harness <h>] [--machine <m>]  the model each harness's jobs run (its default and repositories),
                                                     beside the models each machine's CLI offers now, asked live
  hopper model set <harness> <model> [--repo <owner/name>] [--machine <m>]
                                                     the harness's default model, or the repository's: only a model a
                                                     machine offers now (--machine: that one)
  hopper model clear <harness> [--repo <owner/name>]  take the default, or the repository's model, off
                                                     harness: ${MODEL_HARNESSES.join(', ')}`;

const LINE = 'model list [--harness <h>] [--machine <m>] | set <harness> <model> [--repo <owner/name>] [--machine <m>] | clear <harness> [--repo <owner/name>]';

const harnessOf = (h: string | undefined): string => {
  if (!h || !(MODEL_HARNESSES as readonly string[]).includes(h)) throw usage(LINE);
  return h;
};

/** What `model list` prints: per harness its choice, and per machine what its CLI said. */
export function modelListing(answer: unknown): unknown {
  const { settings, offers } = answer as { settings: ModelSettings; offers: { machine: string; harness: string; offer: ModelOffer }[] };
  const harnesses = [...new Set(offers.map((o) => o.harness))];
  return harnesses.map((h) => ({
    harness: h, chosen: settings[h as keyof ModelSettings] ?? {},
    machines: offers.filter((o) => o.harness === h).map((o) => ({ machine: o.machine, ...('models' in o.offer ? { offered: o.offer.models.map((m) => m.id) } : o.offer) })),
  }));
}

export function modelCall(args: string[]): Call {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, strict: true, options: { harness: { type: 'string' }, machine: { type: 'string' }, repo: { type: 'string' } } });
  } catch {
    throw usage(LINE);
  }
  const { values: v, positionals: [verb, ...rest] } = parsed;
  if (v.repo !== undefined && !/^[^/\s]+\/[^/\s]+$/.test(v.repo)) throw usage(LINE);
  if (verb === 'list' && rest.length === 0 && v.repo === undefined) {
    const q = new URLSearchParams({ ...(v.harness ? { harness: harnessOf(v.harness) } : {}), ...(v.machine ? { machine: v.machine } : {}) }).toString();
    return { role: 'viewer', path: `/api/models${q ? `?${q}` : ''}`, pick: modelListing };
  }
  if (v.harness !== undefined) throw usage(LINE);
  if (verb === 'set' && rest.length === 2) {
    const [harness, model] = [harnessOf(rest[0]), rest[1]!];
    return { role: 'admin', path: '/ui/api/model-settings', body: async () => ({ harness, model, ...(v.repo ? { repo: v.repo } : {}), ...(v.machine ? { machine: v.machine } : {}) }), pick: (a) => (a as { settings: unknown }).settings };
  }
  if (verb === 'clear' && rest.length === 1 && v.machine === undefined) {
    const harness = harnessOf(rest[0]);
    return { role: 'admin', path: '/ui/api/model-settings', body: async () => ({ harness, model: null, ...(v.repo ? { repo: v.repo } : {}) }), pick: (a) => (a as { settings: unknown }).settings };
  }
  throw usage(LINE);
}
