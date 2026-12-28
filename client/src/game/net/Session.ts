import {
  CLOSE_REPLACED, decodeState, encodeState, findTrack, PROTOCOL_VERSION,
  type CarState, type ClientMessage, type ErrorCode, type PlayerInfo, type ServerMessage, type TrackLayout,
} from '@racing-sim/shared';

export type SessionStatus = 'offline' | 'connecting' | 'online' | 'reconnecting';
export type SessionError = ErrorCode | 'unreachable' | 'replaced' | 'lost';

export interface SessionEvents {
  status(status: SessionStatus): void;
  /** The first connection is taking long: the server is probably starting up. */
  waking(): void;
  /** Entered a room (first time or after a reconnect). */
  joined(room: string, self: PlayerInfo, track: TrackLayout): void;
  /** The host changed the track. */
  track(track: TrackLayout): void;
  players(players: PlayerInfo[]): void;
  state(id: number, state: CarState): void;
  lap(id: number, time: number, best: boolean): void;
  error(code: SessionError): void;
}

const CONNECT_TIMEOUT = 6000;
/** A free host stops an idle server; starting it again takes about a minute. */
const WAKE_TIMEOUT = 100_000;
const WAKE_RETRY = 2000;
/** An awake server answers sooner than this. */
const WAKE_NOTICE = 3000;
const PING_EVERY = 2000;
/** No answer for this long: the connection is dead even if the socket doesn't know it yet. */
const PONG_TIMEOUT = 6000;
const RETRY_DELAYS = [500, 1000, 2000, 4000, 4000, 4000, 4000];

interface Place {
  room: string;
  name: string;
  token: string;
}

/** Connection to a multiplayer room: joining, reconnecting, clock sync. */
export class Session {
  id = -1;
  room: string | null = null;
  status: SessionStatus = 'offline';

  private socket: WebSocket | null = null;
  /** Our place in the room; kept while reconnecting. */
  private place: Place | null = null;
  private retries = 0;
  private retryTimer = 0;
  private connectTimer = 0;
  private noticeTimer = 0;
  /** When to give up on the first connection. */
  private deadline = 0;
  private pingTimer = 0;
  private unanswered: number | null = null;
  /** Server clock minus local clock (ms), from the quickest recent pings. */
  private offset = 0;
  /** Pings answered since connecting, up to the end of the initial sync. */
  private synced = 0;
  private pings: { rtt: number; offset: number }[] = [];

  constructor(
    private readonly url: string,
    private readonly events: SessionEvents,
    /** The server may be asleep: keep trying for a while before giving up. */
    private readonly canSleep = false,
  ) {}

  /** Start a sleeping server before the player needs it. */
  wake(): void {
    if (!this.canSleep) return;
    const url = new URL('/health', this.url.replace(/^ws/, 'http'));
    // Only the request matters, not the answer.
    fetch(url, { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
  }

  create(name: string, track: TrackLayout): void {
    this.start({ t: 'create', v: PROTOCOL_VERSION, name, track: track.id });
  }

  join(room: string, name: string, token?: string): void {
    this.start({ t: 'join', v: PROTOCOL_VERSION, name, room, token });
  }

  leave(): void {
    if (this.status === 'online') this.send({ t: 'leave' });
    this.stop();
  }

  /** Token for taking this place back after a page reload. */
  get token(): string | null {
    return this.place?.token ?? null;
  }

  /** Current server time (ms). */
  now(): number {
    return performance.now() + this.offset;
  }

  /** Round trip time (ms), null before the first answer. */
  get ping(): number | null {
    return this.pings.length ? Math.min(...this.pings.map((p) => p.rtt)) : null;
  }

  sendState(state: CarState): void {
    // With a backlog the state would arrive too late to be useful anyway.
    if (this.status === 'online' && this.socket!.bufferedAmount < 4096) this.send({ t: 'state', s: encodeState(state) });
  }

  sendTrack(track: TrackLayout): void {
    if (this.status === 'online') this.send({ t: 'track', track: track.id });
  }

  sendLap(time: number): void {
    if (this.status === 'online') this.send({ t: 'lap', time });
  }

  // ---------------------------------------------------------------- connection

  private start(hello: ClientMessage): void {
    window.clearTimeout(this.noticeTimer);
    this.deadline = performance.now() + (this.canSleep ? WAKE_TIMEOUT : 0);
    if (this.canSleep && !this.place) this.noticeTimer = window.setTimeout(() => this.events.waking(), WAKE_NOTICE);
    this.open(hello);
  }

  private open(hello: ClientMessage): void {
    this.drop();
    this.setStatus(this.place ? 'reconnecting' : 'connecting');
    const socket = new WebSocket(this.url);
    this.socket = socket;
    this.connectTimer = window.setTimeout(() => this.connectionLost(hello), CONNECT_TIMEOUT);
    // Every handler checks that it still belongs to the current socket.
    socket.onopen = () => {
      if (socket !== this.socket) return;
      this.pings = [];
      this.synced = 0;
      this.unanswered = null;
      this.sendPing();
      this.pingTimer = window.setInterval(() => this.sendPing(), PING_EVERY);
      this.send(hello);
    };
    socket.onmessage = (e) => {
      if (socket === this.socket) this.receive(JSON.parse(e.data as string) as ServerMessage);
    };
    socket.onclose = (e) => {
      if (socket !== this.socket) return;
      if (e.code === CLOSE_REPLACED) this.fail('replaced');
      else this.connectionLost(hello);
    };
  }

  private receive(m: ServerMessage): void {
    switch (m.t) {
      case 'pong': {
        this.unanswered = null;
        const rtt = performance.now() - m.c;
        this.pings.push({ rtt, offset: m.s + rtt / 2 - performance.now() });
        if (this.pings.length > 10) this.pings.shift();
        // The quickest answer had the least queueing, so its estimate is the most accurate.
        const estimate = this.pings.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
        if (this.synced < 5) {
          // A few quick pings right after connecting, for a good estimate from the start.
          this.offset = estimate;
          this.synced++;
          window.setTimeout(() => this.sendPing(), 60);
        } else {
          // Later corrections are tiny steps: a jumping clock would make the other cars jump.
          this.offset += Math.max(-1, Math.min(1, estimate - this.offset));
        }
        break;
      }
      case 'welcome': {
        const track = findTrack(m.track);
        if (!track) return this.fail('version');
        window.clearTimeout(this.connectTimer);
        window.clearTimeout(this.noticeTimer);
        this.retries = 0;
        this.id = m.id;
        this.room = m.room;
        const self = m.players.find((p) => p.id === m.id)!;
        this.place = { room: m.room, name: self.name, token: m.token };
        this.setStatus('online');
        this.events.joined(m.room, self, track);
        this.events.players(m.players);
        break;
      }
      case 'track': {
        const track = findTrack(m.track);
        if (!track) return this.fail('version');
        this.events.track(track);
        this.events.players(m.players);
        break;
      }
      case 'players':
        this.events.players(m.players);
        break;
      case 'states':
        for (const s of m.s) {
          const state = s[0] === this.id ? null : decodeState(s, 1);
          if (state) this.events.state(s[0], state);
        }
        break;
      case 'lap':
        this.events.lap(m.id, m.time, m.best);
        break;
      case 'error':
        this.fail(m.code);
    }
  }

  private connectionLost(hello?: ClientMessage): void {
    this.drop();
    if (!this.place) {
      if (hello && performance.now() < this.deadline) {
        this.retryTimer = window.setTimeout(() => this.open(hello), WAKE_RETRY);
        return;
      }
      this.fail('unreachable');
      return;
    }
    if (this.retries >= RETRY_DELAYS.length) {
      this.fail('lost');
      return;
    }
    this.setStatus('reconnecting');
    const { room, name, token } = this.place;
    this.retryTimer = window.setTimeout(() => this.join(room, name, token), RETRY_DELAYS[this.retries++]);
  }

  private fail(code: SessionError): void {
    this.stop();
    this.events.error(code);
  }

  private stop(): void {
    this.drop();
    window.clearTimeout(this.noticeTimer);
    this.place = null;
    this.room = null;
    this.retries = 0;
    this.setStatus('offline');
  }

  /** Forget the socket and all timers. */
  private drop(): void {
    window.clearTimeout(this.connectTimer);
    window.clearTimeout(this.retryTimer);
    window.clearInterval(this.pingTimer);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private sendPing(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (this.unanswered !== null && now - this.unanswered > PONG_TIMEOUT) {
      this.connectionLost();
      return;
    }
    this.unanswered ??= now;
    this.send({ t: 'ping', c: now });
  }

  private send(m: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(m));
  }

  private setStatus(status: SessionStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.events.status(status);
  }
}
