// The model setting (issue #3500, design.md "The model setting"): which model each harness's jobs run. `GET /api/model-settings`
// answers the kept choice only; `GET /api/models` asks the machines' agent CLIs live for the models they offer now, beside the
// choice, and keeps nothing of what they said. `POST /ui/api/model-settings` sets or clears a harness's default or a
// repository's override, an admin's: a model is set only when a machine offers it now, asked live.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MODEL_HARNESSES, withModel, type ModelHarness, type ModelOffer, type ModelSettings } from '../../domain/model-settings.ts';
import type { MachineSnapshot } from '../../domain/types.ts';
import type { Operation } from '../openapi-operation.ts';
import { HttpError, parseWith } from '../errors.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** A model id as a CLI takes it: `claude-opus-5-5`, `gpt-6.2-sol`, `opencode/big-pickle`, `claude-opus-5-5[1m]`. */
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/;
const harness = z.enum(MODEL_HARNESSES);
export const modelSettingBody = z.strictObject({
  harness,
  model: z.string().regex(MODEL, 'a model id: letters, digits and . _ : / @ [ ] -').nullable(),
  repo: z.string().regex(REPO, 'a repository is owner/name').optional(),
  machine: z.string().min(1).max(200).optional(),
});
const modelsQuery = z.strictObject({ harness: harness.optional(), machine: z.string().min(1).max(200).optional() });

export interface MachineModels { machine: string; harness: ModelHarness; offer: ModelOffer }

const SETTINGS = '`settings`: per harness (`claude-code`, `codex`, `omp`, `opencode`) its `default` and `repos` (`owner/name` → model): the chosen model names only, never a list of models.';

export const MODEL_SETTINGS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/model-settings', tag: 'Jobs', summary: 'The model setting', description: `Issue #3500: which model each harness's jobs run. A job's own model wins, then its repository's, then the harness's default; with none, the launch passes no model. Nothing here is a list of models. ${SETTINGS}`, returns: '`{ settings, harnesses }`' },
  { method: 'get', path: '/api/models', tag: 'Jobs', summary: 'The models the machines offer now', description: `Issue #3500: asks each machine's agent CLI live, through the machine's own connection, for the models it offers now — \`harness\` and \`machine\` narrow the asks —, and keeps nothing of the answers. Each answer: \`offer\` is \`{ models }\` (each \`id\`, \`name\`, \`description\`; empty: none offered), \`{ unlisted }\` (the CLI gives no list) or \`{ problem }\` (it could not be asked). ${SETTINGS}`, returns: '`{ settings, offers: [{ machine, harness, offer }] }`', errors: [400] },
  { method: 'post', path: '/ui/api/model-settings', tag: 'Jobs', summary: 'Set a harness\'s model', description: `Issue #3500: \`model\` for \`harness\`, as its default, or for \`repo\` only; \`null\` clears it. A model is set only when a machine's CLI offers it now, asked live (\`machine\`, else every machine): else 400 names what each machine said. It applies to each launch from then on, which checks it again. ${SETTINGS}`, role: 'admin', body: modelSettingBody, returns: '`{ settings, offers }`', errors: [400] },
];

async function asked(t: TenantParts, harnesses: readonly ModelHarness[], machine?: string): Promise<MachineModels[]> {
  const machines: MachineSnapshot[] = (await t.modelOffers.machines()).filter((m) => !machine || m.id === machine);
  if (machine && machines.length === 0) throw new HttpError(400, `no machine ${machine}`);
  return Promise.all(machines.flatMap((m) => harnesses.map(async (h) => ({ machine: m.id, harness: h, offer: await t.modelOffers.offered(m, h) }))));
}

const said = (o: MachineModels): string => ('problem' in o.offer ? `${o.machine}: ${o.offer.problem}` : 'unlisted' in o.offer ? `${o.machine}: ${o.offer.unlisted}`
  : `${o.machine}: ${o.offer.models.length ? o.offer.models.map((m) => m.id).join(', ') : 'no model'}`);

export function registerModelSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/model-settings', async (req) => ({ settings: o.tenant(req).store.settings.getModelSettings(), harnesses: MODEL_HARNESSES }));
  app.get('/api/models', async (req) => {
    const q = parseWith(modelsQuery, req.query);
    const t = o.tenant(req);
    return { settings: t.store.settings.getModelSettings(), offers: await asked(t, q.harness ? [q.harness] : MODEL_HARNESSES, q.machine) };
  });
  app.post('/ui/api/model-settings', o.admin, async (req) => {
    if (!signedInOf(req)) throw new HttpError(401, 'sign in to change the model setting');
    const t = o.tenant(req);
    const b = parseWith(modelSettingBody, req.body);
    let offers: MachineModels[] = [];
    if (b.model !== null) {
      offers = await asked(t, [b.harness], b.machine);
      const model = b.model;
      if (!offers.some((x) => 'models' in x.offer && x.offer.models.some((m) => m.id === model))) {
        throw new HttpError(400, `no machine offers ${model} for ${b.harness} now: ${offers.length ? offers.map(said).join('; ') : 'there is no machine to ask'}`);
      }
    }
    let settings: ModelSettings = {};
    t.store.tx(() => {
      settings = withModel(t.store.settings.getModelSettings(), b.harness, b.model ?? undefined, b.repo);
      t.store.settings.setModelSettings(settings);
    });
    return { settings, offers };
  });
}
