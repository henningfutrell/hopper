// The model setting's view (issue #3500): the models the machines offered when the person asked, never kept.
export interface OfferedModel { id: string; name?: string; description?: string }
export type ModelOffer = { models: OfferedModel[] } | { unlisted: string } | { problem: string };
export interface MachineModels { machine: string; harness: string; offer: ModelOffer }
export type ModelSettings = Partial<Record<string, { default?: string; repos?: Record<string, string> }>>;

/** Every model id a machine offered for the harness, each once, in the order the machines gave them. */
export function offeredIds(offers: readonly MachineModels[]): string[] {
  return [...new Set(offers.flatMap((o) => ('models' in o.offer ? o.offer.models.map((m) => m.id) : [])))];
}

/** One machine's answer as a line: what it offers, or why it could not say. */
export function offerLine(o: MachineModels): string {
  if ('problem' in o.offer) return `${o.machine}: could not be asked: ${o.offer.problem}`;
  if ('unlisted' in o.offer) return `${o.machine}: gives no list: ${o.offer.unlisted}`;
  const { models } = o.offer;
  return models.length ? `${o.machine} offers ${models.map((m) => (m.name && m.name !== m.id ? `${m.id} (${m.name})` : m.id)).join(', ')}` : `${o.machine} offers no model`;
}
