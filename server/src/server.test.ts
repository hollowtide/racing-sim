import { CLOSE_FLOOD, encodeState, PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '@racing-sim/shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startServer } from './server';

let server: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => void (server = await startServer({ port: 0, host: '127.0.0.1', maxRooms: 3 })));
afterAll(() => server.close());

async function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  const inbox: ServerMessage[] = [];
  let wake = () => {};
  socket.on('message', (d) => {
    inbox.push(JSON.parse(d.toString()) as ServerMessage);
    wake();
  });
  await new Promise((r) => socket.once('open', r));
  return {
    socket,
    send: (m: ClientMessage | string) => socket.send(typeof m === 'string' ? m : JSON.stringify(m)),
    /** Next message of a type, consuming everything before it. */
    async next<T extends ServerMessage['t']>(t: T): Promise<Extract<ServerMessage, { t: T }>> {
      for (;;) {
        while (inbox.length) {
          const m = inbox.shift()!;
          if (m.t === t) return m as Extract<ServerMessage, { t: T }>;
        }
        await new Promise<void>((r) => (wake = r));
      }
    },
  };
}
const v = PROTOCOL_VERSION;

it('lets two players meet and see each other move', async () => {
  const [a, b] = [await connect(), await connect()];
  a.send({ t: 'create', v, name: 'Ala', track: 'pinewood' });
  const hello = await a.next('welcome');
  b.send({ t: 'join', v, name: 'Olek', room: hello.room.toLowerCase() });
  const joined = await b.next('welcome');
  expect(joined.players.map((p) => p.name)).toEqual(['Ala', 'Olek']);
  expect(joined.track).toBe('pinewood');
  expect((await a.next('players')).players).toHaveLength(2);

  a.send({ t: 'ping', c: 7 });
  const pong = await a.next('pong');
  expect(pong.c).toBe(7);
  const s = encodeState({ time: pong.s, x: 5, y: 0.5, z: 1, qx: 0, qy: 0, qz: 0, qw: 1, vx: 9, vy: 0, vz: 0, steer: 0, braking: false });
  a.send({ t: 'state', s });
  expect((await b.next('states')).s).toEqual([[hello.id, ...s]]);

  // Connection lost, then back in the same place.
  a.socket.terminate();
  expect((await b.next('players')).players[0].online).toBe(false);
  const again = await connect();
  again.send({ t: 'join', v, name: 'Ala', room: hello.room, token: hello.token });
  expect((await again.next('welcome')).id).toBe(hello.id);

  again.send({ t: 'leave' });
  await b.next('players'); // Ala is back
  expect((await b.next('players')).players.map((p) => p.name)).toEqual(['Olek']);
  again.socket.close();
  b.socket.close();
});

it('explains why joining failed', async () => {
  const a = await connect();
  a.send({ t: 'join', v, name: 'A', room: 'ZZZZ' });
  expect((await a.next('error')).code).toBe('no-room');
  a.send(JSON.stringify({ t: 'create', v: v - 1, name: 'A' })); // an older client doesn't send a track
  expect((await a.next('error')).code).toBe('version');
  a.socket.close();
});

it('survives garbage and cuts off floods', async () => {
  const a = await connect();
  a.send('not json');
  a.send('{"t":"state","s":[1,2,3]}');
  a.send({ t: 'ping', c: 1 });
  await a.next('pong');
  const closed = new Promise<number>((r) => a.socket.once('close', r));
  for (let i = 0; i < 1000; i++) a.send({ t: 'ping', c: i });
  expect(await closed).toBe(CLOSE_FLOOD);

  const health = await fetch(`http://127.0.0.1:${server.port}/health`);
  expect(await health.json()).toMatchObject({ ok: true });
});
