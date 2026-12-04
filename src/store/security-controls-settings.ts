// The security controls (issue #3176, design.md "Security controls"), apart from settings.ts for its size: a user's
// key-value setting, every control off when never set.
import { NO_SECURITY_CONTROLS, type SecurityControlsSettings } from '../domain/security-controls.ts';

export function securityControlsSettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getSecurityControls(): SecurityControlsSettings;
  setSecurityControls(controls: SecurityControlsSettings): void;
} {
  return {
    getSecurityControls() {
      const text = read('securityControls');
      return text === undefined ? NO_SECURITY_CONTROLS : { ...NO_SECURITY_CONTROLS, ...(JSON.parse(text) as Partial<SecurityControlsSettings>) };
    },
    setSecurityControls: ({ all, orgs, repos, machines }) => write('securityControls', JSON.stringify({ all, orgs, repos, machines })),
  };
}
