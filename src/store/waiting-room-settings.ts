// The waiting room's setting (issue #3025, design.md "The waiting room"), apart from settings.ts for its size: a user's
// key-value setting. Absent until a person sets it: the engine then uses the default. A setting kept before part 4 has no
// room order or priority levels: it reads with the default ones.
import { DEFAULT_WAITING_ROOM, type WaitingRoomSettings } from '../domain/waiting-room.ts';

export function waitingRoomSettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getWaitingRoom(): WaitingRoomSettings | undefined;
  setWaitingRoom(room: WaitingRoomSettings): void;
} {
  return {
    getWaitingRoom() {
      const text = read('waitingRoom');
      if (text === undefined) return undefined;
      const kept = JSON.parse(text) as Partial<WaitingRoomSettings>;
      return { ...kept, order: kept.order ?? DEFAULT_WAITING_ROOM.order, priorityLevels: kept.priorityLevels ?? DEFAULT_WAITING_ROOM.priorityLevels } as WaitingRoomSettings;
    },
    setWaitingRoom: ({ disposition, waitLabels, hotLabels, dependencyHolds, overrides, order, priorityLevels }) => write('waitingRoom', JSON.stringify({ disposition, waitLabels, hotLabels, dependencyHolds, overrides, order, priorityLevels })),
  };
}
