import {
  decodeState, DEFAULT_TRACK, hostOf, lapLimits, MAX_LAP_TIME, MAX_PLAYERS,
  type CarState, type PlayerInfo, type ServerMessage, type TrackLayout, type WireState,
} from '@racing-sim/shared';
import { randomUUID } from 'node:crypto';

/** What a room needs from a player's connection. */
export interface Peer {
  /** `droppable` messages may be skipped when the connection can't keep up. */
  send(text: string, droppable?: boolean): void;
  /** Close because the player came back on another connection. */
  replaced(): void;
}

export interface Player {
  readonly id: number;
  readonly slot: number;
  readonly token: string;
  name: string;
  /** Null while disconnected. */
  peer: Peer | null;
  /** When the connection was lost (ms). */
  lostAt: number;
  best: number | null;
  laps: number;
  state: CarState | null;
  /** Wire form of a state that hasn't been broadcast yet. */
  pending: WireState | null;
  /** Since the last lap or jump: start time (ms) and metres driven. Used to check lap times. */
  lapSince: number;
  lapDistance: number;
}

/** How long a disconnected player's place is kept (ms). */
export const KEEP_PLACE = 30_000;
/** Faster than this between two states (m/s) means the car was reset, not driven. */
const MAX_SPEED = 110;

/**
 * Up to eight players driving together. Clients simulate their own cars; the room passes the
 * states on, keeps the list of players and checks that reported laps are possible.
 * No sockets or timers in here: time is always passed in, so everything can be tested directly.
 */
export class Room {
  private readonly players: Player[] = [];
  private nextId = 1;
  /** Since when nobody is connected (ms), null if somebody is. */
  emptySince: number | null;

  constructor(
    readonly code: string,
    now: number,
    private track: TrackLayout = DEFAULT_TRACK,
  ) {
    this.emptySince = now;
  }

  /** Null if the room is full. */
  join(peer: Peer, name: string, token: string | undefined, now: number): Player | null {
    let player = token ? this.players.find((p) => p.token === token) : undefined;
    if (player) {
      player.peer?.replaced();
      player.peer = peer;
      player.name = name;
    } else {
      const slot = Array.from({ length: MAX_PLAYERS }, (_, i) => i).find((i) => !this.players.some((p) => p.slot === i));
      if (slot === undefined) return null;
      player = {
        id: this.nextId++, slot, token: randomUUID(), name, peer, lostAt: 0,
        best: null, laps: 0, state: null, pending: null, lapSince: now, lapDistance: 0,
      };
      this.players.push(player);
    }
    this.emptySince = null;
    send(peer, { t: 'welcome', room: this.code, track: this.track.id, id: player.id, token: player.token, players: this.info() });
    this.broadcast({ t: 'players', players: this.info() }, player);
    return player;
  }

  leave(player: Player, now: number): void {
    const i = this.players.indexOf(player);
    if (i < 0) return;
    this.players.splice(i, 1);
    player.peer = null;
    this.changed(now);
  }

  /** Connection lost: keep the place for a while, the player may come back. */
  disconnect(player: Player, now: number): void {
    player.peer = null;
    player.state = player.pending = null;
    player.lostAt = now;
    this.changed(now);
  }

  /** Give up places of players who didn't return in time. */
  sweep(now: number): void {
    for (const p of this.players.filter((q) => !q.peer && now - q.lostAt >= KEEP_PLACE)) this.leave(p, now);
  }

  /** Move everyone to another track. Only the host may do that. */
  setTrack(player: Player, track: TrackLayout, now: number): boolean {
    if (track === this.track || hostOf(this.info())?.id !== player.id) return false;
    this.track = track;
    for (const p of this.players) {
      p.best = null;
      p.laps = 0;
      p.state = p.pending = null;
      p.lapSince = now;
      p.lapDistance = 0;
    }
    this.broadcast({ t: 'track', track: track.id, players: this.info() });
    return true;
  }

  setState(player: Player, wire: WireState, now: number): void {
    const state = decodeState(wire);
    if (!state) return;
    // Clocks are only roughly in sync, but a time far off would break the other players' playback.
    if (state.time > now + 100 || state.time < now - 1000) return;
    const last = player.state;
    if (last) {
      if (state.time <= last.time) return; // late or repeated
      const moved = Math.hypot(state.x - last.x, state.y - last.y, state.z - last.z);
      if (moved > (MAX_SPEED * (state.time - last.time)) / 1000 + 3) {
        player.lapDistance = 0;
        player.lapSince = now;
      } else {
        player.lapDistance += moved;
      }
    }
    player.state = state;
    player.pending = wire;
  }

  /** The client measures the lap; the server only accepts what the driven distance and time allow. */
  lap(player: Player, time: number, now: number): boolean {
    const elapsed = (now - player.lapSince) / 1000;
    const least = lapLimits(this.track);
    const possible = time >= least.time && time <= MAX_LAP_TIME && time <= elapsed + 0.5 && player.lapDistance >= least.distance;
    player.lapSince = now;
    player.lapDistance = 0;
    if (!possible) return false;

    player.laps++;
    const best = player.best === null || time < player.best;
    if (best) player.best = time;
    this.broadcast({ t: 'lap', id: player.id, time, best });
    this.broadcast({ t: 'players', players: this.info() });
    return true;
  }

  /** Send everyone the car states that arrived since the last call. */
  flush(): void {
    const s: number[][] = [];
    for (const p of this.players) {
      if (p.pending) s.push([p.id, ...p.pending]);
      p.pending = null;
    }
    if (s.length === 0 || this.players.length < 2) return;
    this.broadcast({ t: 'states', s }, undefined, true);
  }

  info(): PlayerInfo[] {
    return this.players.map((p) => ({ id: p.id, name: p.name, slot: p.slot, best: p.best, laps: p.laps, online: p.peer !== null }));
  }

  private changed(now: number): void {
    if (!this.players.some((p) => p.peer)) this.emptySince ??= now;
    this.broadcast({ t: 'players', players: this.info() });
  }

  private broadcast(message: ServerMessage, except?: Player, droppable = false): void {
    const text = JSON.stringify(message);
    for (const p of this.players) if (p !== except) p.peer?.send(text, droppable);
  }
}

export function send(peer: Peer, message: ServerMessage): void {
  peer.send(JSON.stringify(message));
}
