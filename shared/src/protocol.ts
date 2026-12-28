import { MAX_NAME_LENGTH, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from './rules';
import { DEFAULT_TRACK, findTrack } from './tracks';

/** One car at one moment. `time` is server time in milliseconds. */
export interface CarState {
  time: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  /** Velocity (m/s). */
  vx: number;
  vy: number;
  vz: number;
  /** Front wheel angle (rad). */
  steer: number;
  braking: boolean;
}

/** Car state on the wire: a plain array, because it is sent 30 times per second. */
export type WireState = number[];

export interface PlayerInfo {
  id: number;
  name: string;
  /** 0..MAX_PLAYERS-1: grid position and car colours. */
  slot: number;
  /** Best lap in this room (s). */
  best: number | null;
  laps: number;
  /** False while the player's connection is down and their place is being kept. */
  online: boolean;
}

/** The player who has been in the room the longest and is connected chooses the track. */
export function hostOf<T extends { online: boolean }>(players: readonly T[]): T | undefined {
  return players.find((p) => p.online);
}

export type ClientMessage =
  | { t: 'ping'; c: number }
  | { t: 'create'; v: number; name: string; track: string }
  /** `token` (from an earlier welcome) takes back the same place after a lost connection. */
  | { t: 'join'; v: number; name: string; room: string; token?: string }
  | { t: 'leave' }
  /** The host moves everyone to another track. */
  | { t: 'track'; track: string }
  | { t: 'state'; s: WireState }
  | { t: 'lap'; time: number };

export type ErrorCode = 'version' | 'no-room' | 'room-full' | 'server-full';

export type ServerMessage =
  /** `c` echoed from the ping, `s` = server time (ms). */
  | { t: 'pong'; c: number; s: number }
  | { t: 'welcome'; room: string; track: string; id: number; token: string; players: PlayerInfo[] }
  /** New track; lap times start over. */
  | { t: 'track'; track: string; players: PlayerInfo[] }
  | { t: 'players'; players: PlayerInfo[] }
  /** Latest states as [player id, ...state]. */
  | { t: 'states'; s: number[][] }
  | { t: 'lap'; id: number; time: number; best: boolean }
  | { t: 'error'; code: ErrorCode };

const STATE_LENGTH = 13;
/** Nothing on the circuit is further away or faster than this. */
const LIMIT = 10_000;

const round = (v: number, digits: number) => Number(v.toFixed(digits));

/** Millimetres are plenty; rounding roughly halves the size of the messages. */
export function encodeState(s: CarState): WireState {
  return [
    round(s.time, 1),
    round(s.x, 3), round(s.y, 3), round(s.z, 3),
    round(s.qx, 4), round(s.qy, 4), round(s.qz, 4), round(s.qw, 4),
    round(s.vx, 2), round(s.vy, 2), round(s.vz, 2),
    round(s.steer, 3),
    s.braking ? 1 : 0,
  ];
}

/** Null if the data isn't a valid car state. `offset` skips leading values (the player id). */
export function decodeState(w: unknown, offset = 0): CarState | null {
  if (!Array.isArray(w) || w.length !== STATE_LENGTH + offset) return null;
  if (!w.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const [time, x, y, z, qx, qy, qz, qw, vx, vy, vz, steer, braking] = w.slice(offset) as number[];
  if ([x, y, z, vx, vy, vz].some((v) => Math.abs(v) > LIMIT)) return null;
  const norm = Math.hypot(qx, qy, qz, qw);
  if (norm < 0.9 || norm > 1.1 || Math.abs(steer) > 2) return null;
  return { time, x, y, z, qx, qy, qz, qw, vx, vy, vz, steer, braking: braking === 1 };
}

/** Validates everything: the server must survive any input. */
export function parseClientMessage(text: string): ClientMessage | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null) return null;
  const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  switch (m.t) {
    case 'ping':
      return number(m.c) ? { t: 'ping', c: m.c } : null;
    case 'create':
      if (!number(m.v) || typeof m.name !== 'string') return null;
      // Clients from before there were tracks still have to get as far as the version check.
      return { t: 'create', v: m.v, name: cleanName(m.name), track: (findTrack(m.track) ?? DEFAULT_TRACK).id };
    case 'join':
      if (!number(m.v) || typeof m.name !== 'string' || typeof m.room !== 'string') return null;
      if (m.token !== undefined && typeof m.token !== 'string') return null;
      return { t: 'join', v: m.v, name: cleanName(m.name), room: cleanRoomCode(m.room), token: m.token };
    case 'leave':
      return { t: 'leave' };
    case 'track': {
      const track = findTrack(m.track);
      return track ? { t: 'track', track: track.id } : null;
    }
    case 'state':
      return decodeState(m.s) ? { t: 'state', s: m.s as WireState } : null;
    case 'lap':
      return number(m.time) ? { t: 'lap', time: m.time } : null;
    default:
      return null;
  }
}

/** Single line, no invisible characters, limited length, never empty. */
export function cleanName(name: string): string {
  const visible = name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim();
  return [...visible].slice(0, MAX_NAME_LENGTH).join('').trim() || 'Driver';
}

/** "ab-cd " -> "ABCD" */
export function cleanRoomCode(code: string): string {
  return [...code.toUpperCase()].filter((c) => ROOM_CODE_ALPHABET.includes(c)).slice(0, ROOM_CODE_LENGTH).join('');
}
