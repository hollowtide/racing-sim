import { TRACKS, type TrackLayout } from '@racing-sim/shared';
import { formatLapTime } from './LapTimer';
import { sampleTrack } from './trackLayout';

const SVG = 'http://www.w3.org/2000/svg';
const MAP = { width: 200, height: 120, margin: 12 };

export interface PickerState {
  current: TrackLayout;
  /** Your best lap on a track (s). */
  best(track: TrackLayout): number | null;
  /** Why the track can't be changed now, if it can't. */
  locked: string | null;
}

/** Dialog with a picture, a map, the length and your best lap for each track. */
export class TrackPicker {
  private readonly dialog = el<HTMLDialogElement>('tracks');
  private readonly list = el('track-list');
  private readonly note = el('track-note');
  private readonly name = el('track-name');

  constructor(
    private readonly state: () => PickerState,
    private readonly choose: (track: TrackLayout) => void,
  ) {
    const open = el('track');
    // No focus on mousedown, so Space (handbrake) can't "click" the button later.
    open.addEventListener('mousedown', (e) => e.preventDefault());
    open.addEventListener('click', () => this.open());
    el('tracks-close').addEventListener('click', () => this.dialog.close());
  }

  setCurrent(track: TrackLayout): void {
    this.name.textContent = track.name;
    // The host may switch tracks while somebody is looking at the list.
    if (this.dialog.open) this.render();
  }

  private open(): void {
    this.render();
    this.dialog.showModal();
    this.list.querySelector<HTMLElement>('[aria-current]')?.focus();
  }

  private render(): void {
    const { current, best, locked } = this.state();
    this.note.textContent = locked ?? '';
    this.list.replaceChildren(
      ...TRACKS.map((track) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'track-card';
        const isCurrent = track === current;
        if (isCurrent) card.setAttribute('aria-current', 'true');
        card.disabled = locked !== null && !isCurrent;
        const { map, length } = outline(track);
        const picture = document.createElement('span');
        picture.className = 'picture';
        picture.style.backgroundImage = `url(${import.meta.env.BASE_URL}assets/track-${track.id}.webp)`;
        picture.append(map.cloneNode(true));
        card.append(
          picture,
          text('b', track.name),
          text('span', track.description, 'about'),
          text('span', `${(length / 1000).toFixed(1)} km · ${track.width} m wide`, 'facts'),
          text('span', `Your best: ${formatLapTime(best(track))}`, 'facts'),
        );
        card.addEventListener('click', () => {
          this.dialog.close();
          if (!isCurrent) this.choose(track);
        });
        return card;
      }),
    );
  }
}

const outlines = new Map<TrackLayout, { map: SVGSVGElement; length: number }>();

/** Track map, scaled to fit, with the start line and direction of travel. */
function outline(track: TrackLayout): { map: SVGSVGElement; length: number } {
  const known = outlines.get(track);
  if (known) return known;
  const { samples, length } = sampleTrack(track);
  const xs = samples.map((s) => s.position.x);
  const zs = samples.map((s) => s.position.z);
  const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const { width, height, margin } = MAP;
  const scale = Math.min((width - margin * 2) / (maxX - minX), (height - margin * 2) / (maxZ - minZ));
  const x = (v: number) => (width / 2 + (v - (minX + maxX) / 2) * scale).toFixed(1);
  const y = (v: number) => (height / 2 + (v - (minZ + maxZ) / 2) * scale).toFixed(1);

  const map = document.createElementNS(SVG, 'svg');
  map.setAttribute('viewBox', `0 0 ${width} ${height}`);
  map.setAttribute('aria-hidden', 'true');
  const road = document.createElementNS(SVG, 'path');
  road.setAttribute('class', 'road');
  road.setAttribute('d', `M${samples.map((s) => `${x(s.position.x)} ${y(s.position.z)}`).join('L')}Z`);
  // An arrowhead on the start line; the start straight always runs to the right.
  const start = document.createElementNS(SVG, 'path');
  start.setAttribute('class', 'start');
  start.setAttribute('d', `M${x(0)} ${y(0)}m-5 -6l11 6l-11 6z`);
  map.append(road, start);

  const result = { map, length };
  outlines.set(track, result);
  return result;
}

function text(tag: string, content: string, className = ''): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = content;
  node.className = className;
  return node;
}

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}
