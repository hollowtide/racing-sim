/** Numbers both sides have to agree on. */

/** Bump on every incompatible protocol change; mismatched clients are asked to reload. */
export const PROTOCOL_VERSION = 1;
export const MAX_PLAYERS = 8;
export const MAX_NAME_LENGTH = 16;
export const ROOM_CODE_LENGTH = 4;
/** No I, O, 0 or 1: they get mixed up when a code is read out loud. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Car states per second, both from a client and in the server's broadcast. */
export const STATE_RATE = 30;

/** Plausibility limits for lap times on the main circuit (~1740 m). */
export const MIN_LAP_TIME = 30;
export const MAX_LAP_TIME = 600;
export const MIN_LAP_DISTANCE = 1500;

/** WebSocket close codes (4000–4999 are free for applications). */
export const CLOSE_REPLACED = 4001;
export const CLOSE_FLOOD = 4002;
