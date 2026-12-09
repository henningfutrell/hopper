// The health list settings' event (issue #3341, design.md "The health list"): an admin's change of the knobs.
// Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { RED_SOURCES } from '../domain/red.ts';

const settings = z.strictObject({ off: z.array(z.enum(RED_SOURCES)), criticalAt: z.number().int().min(1), clearedMinutes: z.number().int().min(0), windowHours: z.number().int().min(1) });

export const RED_EVENT_SCHEMAS = {
  'red.settings_changed': z.strictObject({ from: settings, to: settings, by: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const RED_EVENT_DOCS = {
  'red.settings_changed': 'An admin changed the health list settings (issue #3341, `POST /ui/api/red-settings`): `off`, the sources whose red items do not count; `criticalAt`, from how many failures an item is critical; `clearedMinutes`, how long a cleared item stays listed; `windowHours`, how far back the records and events are read. `from` and `to` are the settings before and after; `by` is who.',
} as const;

/** Its examples (examples.ts). */
export const RED_EVENT_EXAMPLES = {
  'red.settings_changed': { from: { off: [], criticalAt: 3, clearedMinutes: 60, windowHours: 24 }, to: { off: ['component-watcher'], criticalAt: 5, clearedMinutes: 60, windowHours: 24 }, by: 'Pat' },
} as const;
