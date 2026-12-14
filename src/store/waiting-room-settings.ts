// The waiting room's setting (issue #3025, design.md "The waiting room"), apart from settings.ts for its size: a user's
// key-value setting. Absent until a person sets it: the engine then uses the default. A setting kept before part 4 has no
// room order or priority levels: it reads with the default ones.
// The waiting room watcher's setting (issue #3026) is kept beside it, also absent until a person sets it, and so are the
// Signal rules (issue #3164 part 4).
import { DEFAULT_WAITING_ROOM, type WaitingRoomSettings } from '../domain/waiting-room.ts';
import type { RoomWatcherSettings } from '../domain/room-watcher.ts';
import type { SignalRules } from '../domain/signal-rules.ts';

/**
 * What a setting written now keeps as `sweepMinutes`, read only by a build before issue #3374 (a steadier update channel runs
 * it on this store): it reads the field as a number. A day, so such a build's timer starts few runs.
 */
const OLDER_BUILD_SWEEP = 1440;

export function waitingRoomSettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getWaitingRoom(): WaitingRoomSettings | undefined;
  setWaitingRoom(room: WaitingRoomSettings): void;
  getRoomWatcher(): RoomWatcherSettings | undefined;
  setRoomWatcher(watcher: RoomWatcherSettings): void;
  getSignalRules(): SignalRules | undefined;
  setSignalRules(rules: SignalRules): void;
} {
  return {
    getWaitingRoom() {
      const text = read('waitingRoom');
      if (text === undefined) return undefined;
      const kept = JSON.parse(text) as Partial<WaitingRoomSettings>;
      return { ...kept, order: kept.order ?? DEFAULT_WAITING_ROOM.order, priorityLevels: kept.priorityLevels ?? DEFAULT_WAITING_ROOM.priorityLevels } as WaitingRoomSettings;
    },
    setWaitingRoom: ({ disposition, waitLabels, hotLabels, dependencyHolds, overrides, order, priorityLevels }) => write('waitingRoom', JSON.stringify({ disposition, waitLabels, hotLabels, dependencyHolds, overrides, order, priorityLevels })),
    getRoomWatcher() {
      const text = read('roomWatcher');
      if (text === undefined) return undefined;
      // A setting kept before issue #3374 holds `sweepMinutes`, the timer it no longer has: left in the row for an older build, dropped here.
      const { level, overrides, sources, harness, model, quietHours } = JSON.parse(text) as RoomWatcherSettings;
      return { level, overrides, sources, ...(harness ? { harness } : {}), ...(model ? { model } : {}), ...(quietHours ? { quietHours } : {}) };
    },
    setRoomWatcher: ({ level, overrides, sources, harness, model, quietHours }) => write('roomWatcher', JSON.stringify({ level, sweepMinutes: OLDER_BUILD_SWEEP, overrides, sources, harness, model, quietHours })),
    getSignalRules() {
      const text = read('signalRules');
      return text === undefined ? undefined : JSON.parse(text) as SignalRules;
    },
    setSignalRules: ({ rules }) => write('signalRules', JSON.stringify({ rules })),
  };
}
