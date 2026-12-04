// Read-only triage (issue #3176 part 3, design.md "Read-only triage"), apart from settings.ts for its size: the kept
// triages of request cards, the newest first, a user's key-value entry. None when never set.
import type { TriageEntry } from '../domain/triage.ts';

export function triageSettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getTriage(): TriageEntry[];
  setTriage(entries: TriageEntry[]): void;
} {
  return {
    getTriage() {
      const text = read('triage');
      return text === undefined ? [] : JSON.parse(text) as TriageEntry[];
    },
    setTriage: (entries) => write('triage', JSON.stringify(entries)),
  };
}
