// The waiting room's setting (issue #3025, design.md "The waiting room"), apart from settings.ts for its size: a user's
// key-value setting. Absent until a person sets it: the engine then uses the default.
import type { WaitingRoomSettings } from '../domain/waiting-room.ts';

export function waitingRoomSettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getWaitingRoom(): WaitingRoomSettings | undefined;
  setWaitingRoom(room: WaitingRoomSettings): void;
} {
  return {
    getWaitingRoom() {
      const text = read('waitingRoom');
      return text === undefined ? undefined : JSON.parse(text) as WaitingRoomSettings;
    },
    setWaitingRoom: ({ disposition, waitLabels, hotLabels, dependencyHolds, overrides }) => write('waitingRoom', JSON.stringify({ disposition, waitLabels, hotLabels, dependencyHolds, overrides })),
  };
}
