import { encodeState, lapLimits, MAX_PLAYERS, TRACKS, type ServerMessage } from '@racing-sim/shared';
import { describe, expect, it } from 'vitest';
import { KEEP_PLACE, Room, type Peer, type Player } from './Room';

function peer() {
  const inbox: ServerMessage[] = [];
  const p: Peer & { closed: boolean } = {
    closed: false,
    send: (text) => void inbox.push(JSON.parse(text) as ServerMessage),
    replaced: () => void (p.closed = true),
  };
  const last = <T extends ServerMessage['t']>(t: T) => inbox.filter((m): m is Extract<ServerMessage, { t: T }> => m.t === t).at(-1);
  return { p, inbox, last };
}

const wire = (time: number, x: number) =>
  encodeState({ time, x, y: 0.5, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, vx: 50, vy: 0, vz: 0, steer: 0, braking: false });

/** Drive `metres` at 50 m/s, 30 states per second. Returns the time afterwards. */
function drive(room: Room, player: Player, from: number, metres: number): number {
  const steps = Math.round((metres / 50) * 30);
  for (let i = 0; i <= steps; i++) room.setState(player, wire(from + (i * 1000) / 30, (i * 50) / 30), from + (i * 1000) / 30);
  return from + (steps * 1000) / 30;
}

describe('Room', () => {
  it('gives every player their own slot and refuses the ninth', () => {
    const room = new Room('TEST', 0);
    const players = Array.from({ length: MAX_PLAYERS }, (_, i) => room.join(peer().p, `P${i}`, undefined, 0)!);
    expect(new Set(players.map((p) => p.slot)).size).toBe(MAX_PLAYERS);
    expect(room.join(peer().p, 'late', undefined, 0)).toBeNull();
    room.leave(players[3], 0);
    expect(room.join(peer().p, 'next', undefined, 0)!.slot).toBe(3);
  });

  it('keeps the place and best lap after a lost connection', () => {
    const room = new Room('TEST', 0);
    const a = room.join(peer().p, 'A', undefined, 0)!;
    const other = peer();
    room.join(other.p, 'B', undefined, 0);
    a.best = 48;
    room.disconnect(a, 1000);
    expect(other.last('players')!.players[0]).toMatchObject({ name: 'A', online: false });
    room.sweep(1000 + KEEP_PLACE - 1);
    expect(room.join(peer().p, 'A', a.token, 20_000)).toBe(a);
    room.disconnect(a, 30_000);
    room.sweep(30_000 + KEEP_PLACE);
    expect(room.info().map((p) => p.name)).toEqual(['B']);
  });

  it('closes the old connection when a player returns before it is noticed as lost', () => {
    const room = new Room('TEST', 0);
    const old = peer();
    const a = room.join(old.p, 'A', undefined, 0)!;
    expect(room.join(peer().p, 'A', a.token, 10)).toBe(a);
    expect(old.p.closed).toBe(true);
    expect(room.info()).toHaveLength(1);
  });

  it('sends each state once', () => {
    const room = new Room('TEST', 0);
    const [a, b] = [peer(), peer()];
    const player = room.join(a.p, 'A', undefined, 0)!;
    room.join(b.p, 'B', undefined, 0);
    room.setState(player, wire(100, 1), 110);
    room.setState(player, wire(90, 0), 111); // older than the last one
    room.flush();
    room.flush();
    expect(b.inbox.filter((m) => m.t === 'states')).toEqual([{ t: 'states', s: [[player.id, ...wire(100, 1)]] }]);
  });

  it('ignores states from the far future or past', () => {
    const room = new Room('TEST', 0);
    const player = room.join(peer().p, 'A', undefined, 0)!;
    room.setState(player, wire(5000, 1), 2000);
    room.setState(player, wire(500, 1), 2000);
    expect(player.state).toBeNull();
  });

  it('lets only the host change the track, and starts the times over', () => {
    const room = new Room('TEST', 0);
    const [first, second] = [peer(), peer()];
    const a = room.join(first.p, 'A', undefined, 0)!;
    const b = room.join(second.p, 'B', undefined, 0)!;
    b.best = 50;
    expect(room.setTrack(b, TRACKS[1], 10)).toBe(false);
    expect(room.setTrack(a, TRACKS[1], 10)).toBe(true);
    expect(second.last('track')).toMatchObject({ track: TRACKS[1].id, players: [{ best: null }, { best: null }] });
    // The next player takes over while the host is away.
    room.disconnect(a, 20);
    expect(room.setTrack(b, TRACKS[2], 30)).toBe(true);
    const late = peer();
    room.join(late.p, 'C', undefined, 40);
    expect(late.last('welcome')!.track).toBe(TRACKS[2].id);
  });

  describe('laps', () => {
    it('accepts a driven lap and tells everyone', () => {
      const room = new Room('TEST', 0);
      const other = peer();
      const player = room.join(peer().p, 'A', undefined, 0)!;
      room.join(other.p, 'B', undefined, 0);
      const t = drive(room, player, 0, 1750);
      expect(room.lap(player, 34.9, t)).toBe(true);
      expect(other.last('lap')).toEqual({ t: 'lap', id: player.id, time: 34.9, best: true });
      expect(other.last('players')!.players[0]).toMatchObject({ best: 34.9, laps: 1 });
    });

    it('refuses laps that were too short, too fast or repeated', () => {
      const room = new Room('TEST', 0);
      const player = room.join(peer().p, 'A', undefined, 0)!;
      expect(room.lap(player, 40, 60_000)).toBe(false); // never moved
      let t = drive(room, player, 60_000, 1750);
      expect(room.lap(player, 12, t)).toBe(false); // impossible time
      t = drive(room, player, t + 1000, 1750);
      expect(room.lap(player, 34.9, t)).toBe(true);
      expect(room.lap(player, 34.9, t + 10)).toBe(false); // same lap again
      expect(player.best).toBe(34.9);
    });

    it('starts over after a car reset', () => {
      const room = new Room('TEST', 0);
      const player = room.join(peer().p, 'A', undefined, 0)!;
      const t = drive(room, player, 0, 1400);
      const end = drive(room, player, t + 33, 300); // jumped back to the start
      expect(room.lap(player, 32, end)).toBe(false);
    });

    it('judges laps by the length of the track', () => {
      const short = TRACKS.reduce((a, b) => (lapLimits(b).distance < lapLimits(a).distance ? b : a));
      for (const [track, ok] of [[short, true], [TRACKS[0], false]] as const) {
        const room = new Room('TEST', 0, track);
        const player = room.join(peer().p, 'A', undefined, 0)!;
        const metres = lapLimits(short).distance + 60;
        const t = drive(room, player, 0, metres);
        expect(room.lap(player, t / 1000, t)).toBe(ok);
      }
    });
  });
});
