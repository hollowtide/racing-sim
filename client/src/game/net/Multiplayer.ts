import { cleanName, cleanRoomCode, hostOf, STATE_RATE, type CarState, type PlayerInfo, type TrackLayout } from '@racing-sim/shared';
import type * as THREE from 'three';
import type { Car } from '../Car';
import { LIVERIES, type Livery } from '../CarModel';
import { formatLapTime } from '../LapTimer';
import { RemoteCar } from './RemoteCar';
import { RoomPanel } from './RoomPanel';
import { Session, type SessionError } from './Session';

/** Address of a separately hosted server (wss://…/ws); by default it's the host of the page. */
const SERVER_URL = (import.meta.env.VITE_SERVER_URL as string | undefined) || undefined;

const NAME_KEY = 'racing-sim:name';
/** Per tab: lets a reloaded page take its place in the room back. */
const PLACE_KEY = 'racing-sim:room';

export interface GameHooks {
  /** Joined a room: get the car ready in its colours on its grid slot. */
  enter(slot: number, livery: Livery, track: TrackLayout): void;
  setTrack(track: TrackLayout): void;
  /** The track the player is on now. */
  currentTrack(): TrackLayout;
  exit(): void;
  message(text: string): void;
}

const ERRORS: Record<SessionError, string> = {
  version: 'The game was updated. Reload the page.',
  'no-room': 'There is no such room. It may have been closed.',
  'room-full': 'This room is full.',
  'server-full': 'The server is full. Try again later.',
  unreachable: "Can't reach the multiplayer server.",
  lost: 'Connection to the server was lost.',
  replaced: 'You joined this room in another window.',
};

/** Ties the network session to the game: other cars, the room panel and the invite link. */
export class Multiplayer {
  private readonly session: Session;
  private readonly panel: RoomPanel;
  private readonly cars = new Map<number, RemoteCar>();
  private players: PlayerInfo[] = [];
  private nextState = 0;
  private readonly state: CarState = {
    time: 0, x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, vx: 0, vy: 0, vz: 0, steer: 0, braking: false,
  };

  constructor(
    private readonly scene: THREE.Scene,
    private readonly hooks: GameHooks,
  ) {
    this.panel = new RoomPanel(localStorage.getItem(NAME_KEY) ?? '', {
      create: (name) => this.session.create(this.rememberName(name), this.hooks.currentTrack()),
      join: (room, name) => this.session.join(room, this.rememberName(name)),
      cancel: () => this.session.status === 'connecting' && this.session.leave(),
      leave: () => this.leave(),
      copyLink: () => void this.copyLink(),
    });

    this.session = new Session(serverUrl(), {
      status: (status) => this.panel.setStatus(status),
      waking: () => this.panel.showProgress('Starting the server. This can take a minute…'),
      joined: (room, self, track) => this.joined(room, self, track),
      track: (track) => this.changeTrack(track),
      players: (players) => this.setPlayers(players),
      state: (id, state) => this.cars.get(id)?.motion.push(state, this.session.now()),
      lap: (id, time, best) => this.lapDone(id, time, best),
      error: (code) => this.failed(code),
    }, SERVER_URL !== undefined);
    this.session.wake();

    this.followLink();
  }

  /** Call every frame; sends the car's state 30 times a second. `lag`: how old the physics state is (s). */
  sendState(car: Car, lag: number): void {
    if (this.session.status !== 'online') return;
    const now = performance.now();
    if (now < this.nextState - 2) return;
    const interval = 1000 / STATE_RATE;
    this.nextState = Math.max(this.nextState + interval, now);

    const s = this.state;
    const p = car.bodyPosition;
    const r = car.bodyRotation;
    const v = car.velocity;
    s.time = this.session.now() - lag * 1000;
    [s.x, s.y, s.z] = [p.x, p.y, p.z];
    [s.qx, s.qy, s.qz, s.qw] = [r.x, r.y, r.z, r.w];
    [s.vx, s.vy, s.vz] = [v.x, v.y, v.z];
    s.steer = car.steerAngle;
    s.braking = car.braking;
    this.session.sendState(s);
  }

  /** Who decides about the track: null outside a room, otherwise the host. */
  get host(): { name: string; isSelf: boolean } | null {
    const host = this.panel.isInRoom ? hostOf(this.players) : undefined;
    return host ? { name: host.name, isSelf: host.id === this.session.id } : null;
  }

  /** Ask the server to move the room to another track; it answers everyone. */
  requestTrack(track: TrackLayout): void {
    this.session.sendTrack(track);
  }

  sendLap(time: number): void {
    this.session.sendLap(time);
  }

  /** Move the other cars; call after the camera has been placed. */
  update(camera: THREE.PerspectiveCamera, player: THREE.Vector3): void {
    if (this.cars.size === 0) return;
    // The renderer updates this only while drawing; name tags need it now.
    camera.updateMatrixWorld();
    const now = this.session.now();
    for (const car of this.cars.values()) car.update(now, camera, player);
  }

  /** Hide the other cars (during a replay). */
  hide(): void {
    for (const car of this.cars.values()) car.hide();
  }

  // ---------------------------------------------------------------- room

  private joined(room: string, self: PlayerInfo, track: TrackLayout): void {
    const returning = this.panel.isInRoom;
    sessionStorage.setItem(PLACE_KEY, JSON.stringify({ room, token: this.session.token }));
    history.replaceState(null, '', roomLink(room));
    this.panel.enterRoom(room);
    // After a short network drop the player just keeps driving.
    if (!returning) this.hooks.enter(self.slot, LIVERIES[self.slot], track);
    else if (track !== this.hooks.currentTrack()) this.changeTrack(track);
    else this.hooks.message('Back online');
  }

  private changeTrack(track: TrackLayout): void {
    this.hooks.setTrack(track);
    for (const car of this.cars.values()) car.restart();
  }

  private setPlayers(players: PlayerInfo[]): void {
    const self = this.session.id;
    for (const p of players) {
      const known = this.players.some((q) => q.id === p.id);
      if (!known && this.players.length > 0 && p.id !== self) this.hooks.message(`${p.name} joined`);
    }
    for (const p of this.players) {
      if (!players.some((q) => q.id === p.id) && p.id !== self) this.hooks.message(`${p.name} left`);
    }
    this.players = players;

    for (const [id, car] of this.cars) {
      if (players.some((p) => p.id === id)) continue;
      car.dispose();
      this.cars.delete(id);
    }
    for (const p of players) {
      if (p.id === self) continue;
      let car = this.cars.get(p.id);
      if (!car) {
        car = new RemoteCar(this.scene, this.panel.tags, LIVERIES[p.slot]);
        this.cars.set(p.id, car);
      }
      car.setName(p.name);
    }
    this.panel.setPlayers(players, self);
  }

  private lapDone(id: number, time: number, best: boolean): void {
    if (id === this.session.id || !best) return;
    const player = this.players.find((p) => p.id === id);
    const fastest = this.players.every((p) => p.id === id || p.best === null || p.best > time);
    if (player && fastest) this.hooks.message(`${player.name}: fastest lap ${formatLapTime(time)}`);
  }

  private leave(): void {
    this.session.leave();
    this.exit();
  }

  private failed(code: SessionError): void {
    const wasInRoom = this.panel.isInRoom;
    this.exit();
    // While typing, the message belongs next to the form.
    if (this.panel.isOpen) this.panel.showError(ERRORS[code]);
    else if (wasInRoom || code !== 'no-room') this.hooks.message(ERRORS[code]);
    else this.panel.open('', ERRORS[code]);
  }

  private exit(): void {
    for (const car of this.cars.values()) car.dispose();
    this.cars.clear();
    this.players = [];
    sessionStorage.removeItem(PLACE_KEY);
    if (!this.panel.isInRoom) return;
    history.replaceState(null, '', location.pathname);
    this.panel.exitRoom();
    this.hooks.exit();
  }

  /** Opened from an invite link: return to the room after a reload, otherwise ask for a name. */
  private followLink(): void {
    const room = cleanRoomCode(new URLSearchParams(location.search).get('room') ?? '');
    if (!room) return;
    try {
      const place = JSON.parse(sessionStorage.getItem(PLACE_KEY) ?? 'null') as { room: string; token: string } | null;
      if (place?.room === room) {
        this.session.join(room, cleanName(localStorage.getItem(NAME_KEY) ?? ''), place.token);
        return;
      }
    } catch {
      // Damaged storage: treat it like a first visit.
    }
    this.panel.open(room);
  }

  private async copyLink(): Promise<void> {
    if (!this.session.room) return;
    const link = roomLink(this.session.room);
    try {
      await navigator.clipboard.writeText(link);
      this.hooks.message('Invite link copied');
    } catch {
      window.prompt('Invite link', link); // clipboard blocked (e.g. no HTTPS)
    }
  }

  private rememberName(name: string): string {
    const clean = cleanName(name);
    localStorage.setItem(NAME_KEY, clean);
    return clean;
  }
}

function roomLink(room: string): string {
  return `${location.origin}${location.pathname}?room=${room}`;
}

function serverUrl(): string {
  return SERVER_URL ?? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}
