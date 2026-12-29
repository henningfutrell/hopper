// The model setting (issue #3500, design.md "The model setting"), apart from settings.ts for its size: a user's key-value
// setting, only the chosen model names, never a list of models.
import { modelSettingsOf, type ModelSettings } from '../domain/model-settings.ts';

export const MODEL_SETTINGS_KEY = 'modelSettings';

export function modelSettingsStore(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getModelSettings(): ModelSettings;
  setModelSettings(s: ModelSettings): void;
} {
  return {
    getModelSettings() {
      const text = read(MODEL_SETTINGS_KEY);
      return text === undefined ? {} : modelSettingsOf(JSON.parse(text));
    },
    setModelSettings: (s) => write(MODEL_SETTINGS_KEY, JSON.stringify(modelSettingsOf(s))),
  };
}
