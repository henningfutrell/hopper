// The Claude default of the model setting (issue #3500, design.md "The model setting"): `claude-opus-5-5`, a full model id
// and not an alias, so Claude Code's own default (which moved) no longer picks the model of a job. Set only where the user
// never set the model setting. A row only: the build before runs on it, and never reads it.
import type { Db } from './db.ts';
import { MODEL_SETTINGS_KEY } from './model-settings-store.ts';

export const CLAUDE_MODEL_DEFAULT = 'claude-opus-5-5';

export function claudeModelDefault(db: Db): void {
  if (db.get('SELECT 1 FROM settings WHERE key = ?', MODEL_SETTINGS_KEY)) return;
  db.run('INSERT INTO settings (key, value) VALUES (?, ?)', MODEL_SETTINGS_KEY, JSON.stringify({ 'claude-code': { default: CLAUDE_MODEL_DEFAULT } }));
}
