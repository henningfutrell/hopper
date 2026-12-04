// The monitor settings (issue #3175 part 7, design.md "Wake-on-change monitors"), apart from settings.ts for its size: a user's
// key-value setting, the defaults when never set.
import { NO_MONITOR_SETTINGS, type MonitorSettings } from '../domain/monitor-settings.ts';

export function monitorSettingsStore(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getMonitorSettings(): MonitorSettings;
  setMonitorSettings(settings: MonitorSettings): void;
} {
  return {
    getMonitorSettings() {
      const text = read('monitorSettings');
      return text === undefined ? NO_MONITOR_SETTINGS : { ...NO_MONITOR_SETTINGS, ...(JSON.parse(text) as Partial<MonitorSettings>) };
    },
    setMonitorSettings: ({ all, orgs, repos, sources }) => write('monitorSettings', JSON.stringify({ all, orgs, repos, sources })),
  };
}
