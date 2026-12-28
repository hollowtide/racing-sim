import { cleanRoomCode, hostOf, ROOM_CODE_LENGTH, type PlayerInfo } from '@racing-sim/shared';
import { LIVERIES } from '../CarModel';
import { formatLapTime } from '../LapTimer';
import type { SessionStatus } from './Session';

export interface RoomActions {
  create(name: string): void;
  join(room: string, name: string): void;
  /** The form was closed. */
  cancel(): void;
  leave(): void;
  copyLink(): void;
}

/** DOM for multiplayer: the join form and the list of players in the room. */
export class RoomPanel {
  readonly tags = el('tags');
  isInRoom = false;

  private readonly hud = el('hud');
  private readonly dialog = el<HTMLDialogElement>('lobby');
  private readonly name = el<HTMLInputElement>('lobby-name');
  private readonly code = el<HTMLInputElement>('lobby-code');
  private readonly error = el('lobby-error');
  private readonly createButton = el<HTMLButtonElement>('lobby-create');
  private readonly joinButton = el<HTMLButtonElement>('lobby-join');
  private readonly roomCode = el('room-code');
  private readonly status = el('room-status');
  private readonly list = el('room-players');

  constructor(name: string, actions: RoomActions) {
    this.name.value = name;
    const click = (id: string, action: () => void) => {
      const button = el(id);
      // No focus on mousedown, so Space (handbrake) can't "click" the button later.
      button.addEventListener('mousedown', (e) => e.preventDefault());
      button.addEventListener('click', action);
    };
    click('online', () => this.open());
    click('room-copy', () => actions.copyLink());
    click('room-leave', () => actions.leave());
    click('lobby-cancel', () => this.dialog.close());
    click('lobby-create', () => {
      this.showError('');
      actions.create(this.name.value);
    });
    this.dialog.addEventListener('close', () => actions.cancel());
    this.dialog.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault(); // stay open until the server answers
      const room = cleanRoomCode(this.code.value);
      if (room.length !== ROOM_CODE_LENGTH) {
        this.showError(`Enter the ${ROOM_CODE_LENGTH}-character room code, or create a new room.`);
        this.code.focus();
        return;
      }
      this.showError('');
      actions.join(room, this.name.value);
    });
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  open(room = '', error = ''): void {
    this.code.value = room;
    this.showError(error);
    if (!this.dialog.open) this.dialog.showModal();
    this.name.focus();
    this.name.select();
  }

  showError(text: string): void {
    this.error.textContent = text;
    this.error.classList.remove('progress');
  }

  showProgress(text: string): void {
    this.error.textContent = text;
    this.error.classList.add('progress');
  }

  setStatus(status: SessionStatus): void {
    this.createButton.disabled = this.joinButton.disabled = status === 'connecting';
    this.status.textContent = status === 'reconnecting' ? 'reconnecting…' : '';
    this.status.classList.toggle('bad', status === 'reconnecting');
  }

  enterRoom(room: string): void {
    this.isInRoom = true;
    this.roomCode.textContent = room;
    this.hud.classList.add('online');
    if (this.dialog.open) this.dialog.close();
  }

  exitRoom(): void {
    this.isInRoom = false;
    this.hud.classList.remove('online');
    this.list.replaceChildren();
  }

  /** Fastest lap first, then those without a time in the order they joined. */
  setPlayers(players: PlayerInfo[], self: number): void {
    const host = hostOf(players);
    const sorted = [...players].sort((a, b) => (a.best ?? Infinity) - (b.best ?? Infinity) || a.id - b.id);
    this.list.replaceChildren(
      ...sorted.map((p, i) => {
        const row = document.createElement('li');
        row.classList.toggle('self', p.id === self);
        row.classList.toggle('away', !p.online);
        row.classList.toggle('fastest', i === 0 && p.best !== null);
        const { paint, accent } = LIVERIES[p.slot];
        const colours = document.createElement('span');
        colours.className = 'colours';
        colours.style.background = `linear-gradient(135deg, ${css(paint)} 55%, ${css(accent)} 55%)`;
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = p.name;
        const time = document.createElement('span');
        time.className = 'time';
        time.textContent = p.best === null ? '–' : formatLapTime(p.best);
        row.append(colours, name);
        if (p === host) {
          const badge = document.createElement('span');
          badge.className = 'host';
          badge.textContent = 'host';
          badge.title = 'Chooses the track';
          row.append(badge);
        }
        row.append(time);
        return row;
      }),
    );
  }
}

const css = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}
