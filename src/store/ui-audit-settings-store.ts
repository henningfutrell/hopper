// The UI audit settings (issue #3232 part 2, design.md "UI audit loop"), apart from settings.ts for its size: a user's
// key-value setting, the defaults (no target, so nothing runs) when never set. Kept as parsed, so a read needs no check.
import { DEFAULT_UI_AUDIT_SETTINGS, type UiAuditSettings } from '../domain/ui-audit-settings.ts';

export function uiAuditSettingsStore(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getUiAuditSettings(): UiAuditSettings;
  setUiAuditSettings(settings: UiAuditSettings): void;
} {
  return {
    getUiAuditSettings() {
      const text = read('uiAudit');
      return text === undefined ? DEFAULT_UI_AUDIT_SETTINGS : { ...DEFAULT_UI_AUDIT_SETTINGS, ...(JSON.parse(text) as Partial<UiAuditSettings>) };
    },
    setUiAuditSettings: ({ on, drivers, targets }) => write('uiAudit', JSON.stringify({ on, drivers, targets })),
  };
}
