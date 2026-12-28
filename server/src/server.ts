import {
  CLOSE_FLOOD, CLOSE_REPLACED, findTrack, parseClientMessage, PROTOCOL_VERSION, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, STATE_RATE,
  type ClientMessage,
} from '@racing-sim/shared';
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import sirv from 'sirv';
import { WebSocketServer, type WebSocket } from 'ws';
import { Room, send, type Peer, type Player } from './Room';

export interface ServerOptions {
  port: number;
  host?: string;
  /** Folder with the built client; served over HTTP if it exists. */
  clientDir?: string;
  maxRooms?: number;
  maxConnections?: number;
}

const MAX_MESSAGE_BYTES = 2048;
/** Messages per second a client may send on average, and in a burst. */
const MESSAGE_RATE = 80;
const MESSAGE_BURST = 200;
/** Skip car states for a client with this much unsent data (bytes). */
const MAX_BACKLOG = 32_768;
const HEARTBEAT = 10_000;
/** Rooms without anybody connected are removed after this time (ms). */
const EMPTY_ROOM_LIFETIME = 60_000;

/** HTTP + WebSocket server. Resolves once it is listening. */
export async function startServer(options: ServerOptions): Promise<{ port: number; close: () => Promise<void> }> {
  const { maxRooms = 200, maxConnections = 500 } = options;
  const rooms = new Map<string, Room>();
  const now = () => performance.now();

  const files = options.clientDir && existsSync(options.clientDir) ? sirv(options.clientDir, { etag: true }) : null;
  const http = createServer((req, res) => {
    const notFound = () => {
      res.statusCode = 404;
      res.end('Not found');
    };
    if (req.url === '/health') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: sockets.clients.size }));
    } else if (files) {
      files(req, res, notFound);
    } else {
      notFound();
    }
  });
  const sockets = new WebSocketServer({ server: http, path: '/ws', maxPayload: MAX_MESSAGE_BYTES });
  const alive = new WeakSet<WebSocket>();

  sockets.on('connection', (socket) => {
    let room: Room | null = null;
    let player: Player | null = null;
    let allowance = MESSAGE_BURST;
    let last = now();

    const peer: Peer = {
      send: (text, droppable) => {
        if (socket.readyState !== socket.OPEN || (droppable && socket.bufferedAmount > MAX_BACKLOG)) return;
        socket.send(text);
      },
      replaced: () => {
        room = player = null;
        socket.close(CLOSE_REPLACED, 'Connected elsewhere');
      },
    };

    const enter = (message: Extract<ClientMessage, { t: 'create' | 'join' }>) => {
      if (message.v !== PROTOCOL_VERSION) return send(peer, { t: 'error', code: 'version' });
      if (player) return;
      const token = message.t === 'join' ? message.token : undefined;
      let target: Room | undefined;
      if (message.t === 'join') {
        target = rooms.get(message.room);
        if (!target) return send(peer, { t: 'error', code: 'no-room' });
      } else {
        if (rooms.size >= maxRooms) return send(peer, { t: 'error', code: 'server-full' });
        target = new Room(newCode(rooms), now(), findTrack(message.track));
        rooms.set(target.code, target);
      }
      player = target.join(peer, message.name, token, now());
      if (!player) return send(peer, { t: 'error', code: 'room-full' });
      room = target;
    };

    alive.add(socket);
    socket.on('pong', () => alive.add(socket));
    socket.on('error', () => socket.terminate());
    if (sockets.clients.size > maxConnections) {
      send(peer, { t: 'error', code: 'server-full' });
      socket.close();
      return;
    }

    socket.on('message', (data, isBinary) => {
      const t = now();
      allowance = Math.min(MESSAGE_BURST, allowance + ((t - last) / 1000) * MESSAGE_RATE);
      last = t;
      if (--allowance < 0) return socket.close(CLOSE_FLOOD, 'Too many messages');

      const message = isBinary ? null : parseClientMessage(data.toString());
      if (!message) return;
      switch (message.t) {
        case 'ping':
          return send(peer, { t: 'pong', c: message.c, s: now() });
        case 'create':
        case 'join':
          return enter(message);
        case 'leave':
          if (room && player) room.leave(player, t);
          room = player = null;
          return;
        case 'track':
          if (room && player) room.setTrack(player, findTrack(message.track)!, t);
          return;
        case 'state':
          if (room && player) room.setState(player, message.s, t);
          return;
        case 'lap':
          if (room && player) room.lap(player, message.time, t);
      }
    });

    socket.on('close', () => {
      if (room && player) room.disconnect(player, now());
      room = player = null;
    });
  });

  const timers = [
    setInterval(() => rooms.forEach((r) => r.flush()), 1000 / STATE_RATE),
    setInterval(() => {
      for (const room of rooms.values()) {
        room.sweep(now());
        if (room.emptySince !== null && now() - room.emptySince > EMPTY_ROOM_LIFETIME) rooms.delete(room.code);
      }
    }, 1000),
    // Connections can die silently (laptop lid, lost Wi-Fi): no answer to a ping means gone.
    setInterval(() => {
      for (const socket of sockets.clients) {
        if (!alive.delete(socket)) socket.terminate();
        else socket.ping();
      }
    }, HEARTBEAT),
  ];

  await listen(http, options);
  return {
    port: (http.address() as AddressInfo).port,
    close: async () => {
      timers.forEach(clearInterval);
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      await new Promise((done) => http.close(done));
    },
  };
}

function listen(http: Server, { port, host }: ServerOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, host, () => {
      http.off('error', reject);
      resolve();
    });
  });
}

function newCode(taken: ReadonlyMap<string, unknown>): string {
  for (;;) {
    const code = Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]).join('');
    if (!taken.has(code)) return code;
  }
}
