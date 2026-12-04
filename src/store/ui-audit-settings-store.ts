// The UI audit settings (issue #3232 part 2, design.md "UI audit loop"), apart from settings.ts for its size: a user's
// key-value setting, the defaults (no target, so nothing runs) when never set. Kept as parsed, so a read needs no check.
// Part 9: the login grants a person gave, a key of their own, so a save of the settings never writes one.
import type { UiLoginGrant } from '../domain/ui-audit-login.ts';
import { DEFAULT_UI_AUDIT_SETTINGS, type UiAuditSettings } from '../domain/ui-audit-settings.ts';

export function uiAuditSettingsStore(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getUiAuditSettings(): UiAuditSettings;
  setUiAuditSettings(settings: UiAuditSettings): void;
  getUiLoginGrants(): UiLoginGrant[];
  setUiLoginGrants(grants: UiLoginGrant[]): void;
} {
  return {
    getUiAuditSettings() {
      const text = read('uiAudit');
      return text === undefined ? DEFAULT_UI_AUDIT_SETTINGS : { ...DEFAULT_UI_AUDIT_SETTINGS, ...(JSON.parse(text) as Partial<UiAuditSettings>) };
    },
    setUiAuditSettings: ({ on, drivers, targets }) => write('uiAudit', JSON.stringify({ on, drivers, targets })),
    getUiLoginGrants() {
      const text = read('uiAuditLoginGrants');
      return text === undefined ? [] : JSON.parse(text) as UiLoginGrant[];
    },
    setUiLoginGrants: (grants) => write('uiAuditLoginGrants', JSON.stringify(grants.map(({ target, scope, by, at }) => ({ target, scope, by, at })))),
  };
}
