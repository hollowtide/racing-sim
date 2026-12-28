import { describe, expect, it } from 'vitest';
import { cleanName, cleanRoomCode, decodeState, encodeState, parseClientMessage, type CarState } from './index';

const state: CarState = {
  time: 1234.56, x: 1.23456, y: 0.5, z: -20, qx: 0, qy: 0.6, qz: 0, qw: 0.8, vx: 50.123, vy: 0, vz: -3, steer: 0.1234, braking: true,
};

describe('car state', () => {
  it('survives the round trip within a millimetre', () => {
    const back = decodeState(JSON.parse(JSON.stringify(encodeState(state))))!;
    expect(back.x).toBeCloseTo(state.x, 2);
    expect(back.qy).toBe(0.6);
    expect(back.braking).toBe(true);
  });

  it('rejects damaged data', () => {
    const wire = encodeState(state);
    expect(decodeState(wire.slice(1))).toBeNull();
    expect(decodeState([...wire, 1])).toBeNull();
    expect(decodeState(wire.with(1, NaN))).toBeNull();
    expect(decodeState(wire.with(1, 1e9))).toBeNull();
    expect(decodeState(wire.with(7, 5))).toBeNull(); // not a rotation
    expect(decodeState('state')).toBeNull();
  });
});

describe('client messages', () => {
  it('ignores anything malformed', () => {
    for (const text of ['', '{', 'null', '[]', '5', '{"t":"nope"}', '{"t":"lap","time":"40"}', '{"t":"join","v":1,"name":"A"}', '{"t":"state","s":[1]}']) {
      expect(parseClientMessage(text), text).toBeNull();
    }
  });

  it('cleans names and room codes', () => {
    expect(cleanName('  Ala\u0000\n  ma\u202E kota  ')).toBe('Ala ma kota');
    expect(cleanName('\u200b ')).toBe('Driver');
    expect(cleanName('🏎'.repeat(40))).toBe('🏎'.repeat(16));
    expect(cleanRoomCode(' ab-cd9')).toBe('ABCD');
  });
});
