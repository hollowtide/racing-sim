import type { Drivetrain } from './Drivetrain';
import { formatLapTime, type LapEvent, type LapTimer } from './LapTimer';

const SHIFT_LIGHTS = 12;
/** Shift lights start at this fraction of the upshift rpm. */
const LIGHTS_FROM = 0.68;

/** DOM overlay: speed, gear, rev lights, lap times and short messages. */
export class Hud {
  private readonly speed = el('speed-value');
  private readonly gear = el('gear');
  private readonly rpm = el('rpm-value');
  private readonly rpmBar = el('rpm-bar');
  private readonly lights: HTMLElement[];
  private readonly current = el('lap-current');
  private readonly last = el('lap-last');
  private readonly best = el('lap-best');
  private readonly lap = el('lap-count');
  private readonly delta = el('delta');
  private readonly toast = el('toast');
  private readonly mute = el('mute');
  private readonly root = el('hud');
  private readonly replayTime = el('replay-time');
  private readonly replayBar = el('replay-bar');
  private toastTimer = 0;

  constructor(
    private readonly upshiftRpm: number,
    private readonly maxRpm: number,
  ) {
    const container = el('shift-lights');
    this.lights = Array.from({ length: SHIFT_LIGHTS }, (_, i) => {
      const led = document.createElement('span');
      led.className = i < 4 ? 'green' : i < 8 ? 'red' : 'blue';
      container.appendChild(led);
      return led;
    });
  }

  /** `delta`: seconds behind (+) or ahead of (−) the ghost, null when there's nothing to compare. */
  update(speedMs: number, drivetrain: Drivetrain, timer: LapTimer, delta: number | null): void {
    this.updateDash(speedMs, drivetrain);

    const from = this.upshiftRpm * LIGHTS_FROM;
    const lit = Math.round(((drivetrain.rpm - from) / (this.upshiftRpm - from)) * SHIFT_LIGHTS);
    // At the shift point (or on the limiter) all lights flash.
    const atShift = drivetrain.rpm >= this.upshiftRpm - 50;
    const flashOn = Math.floor(performance.now() / 70) % 2 === 0;
    this.lights.forEach((led, i) => led.classList.toggle('on', atShift ? flashOn : lit > i));

    this.current.textContent = timer.running ? formatLapTime(timer.current) : formatLapTime(null);
    this.last.textContent = formatLapTime(timer.last);
    this.best.textContent = formatLapTime(timer.best);
    this.lap.textContent = String(timer.lap);

    this.delta.classList.toggle('visible', delta !== null);
    if (delta !== null) {
      const ahead = delta <= 0;
      this.delta.textContent = `${ahead ? '−' : '+'}${Math.abs(delta).toFixed(2)}`;
      this.delta.classList.toggle('ahead', ahead);
    }
  }

  /** Switch between the driving overlay and the TV-style replay overlay. */
  setReplay(on: boolean): void {
    this.root.classList.toggle('replay', on);
    this.toast.classList.remove('visible');
  }

  updateReplay(speedMs: number, drivetrain: Drivetrain, time: number, duration: number): void {
    this.updateDash(speedMs, drivetrain);
    this.replayTime.textContent = `${formatLapTime(time)} / ${formatLapTime(duration)}`;
    this.replayBar.style.transform = `scaleX(${time / duration})`;
  }

  private updateDash(speedMs: number, drivetrain: Drivetrain): void {
    this.speed.textContent = String(Math.round(Math.abs(speedMs) * 3.6));
    this.gear.textContent = drivetrain.gearLabel;
    this.rpm.textContent = String(Math.round(drivetrain.rpm / 100) * 100);
    this.rpmBar.style.transform = `scaleX(${Math.min(drivetrain.rpm / this.maxRpm, 1)})`;
  }

  /** Calls `toggle` when the mute button is clicked. */
  onMuteClick(toggle: () => void): void {
    // No focus on mousedown, so Space (handbrake) can't "click" the button later.
    this.mute.addEventListener('mousedown', (e) => e.preventDefault());
    this.mute.addEventListener('click', toggle);
  }

  setMuted(muted: boolean): void {
    this.mute.classList.toggle('muted', muted);
    this.mute.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
  }

  onLapEvent(event: LapEvent): void {
    switch (event.type) {
      case 'started':
        this.show('GO!');
        break;
      case 'completed':
        this.show(event.isBest ? `New best: ${formatLapTime(event.time)}` : formatLapTime(event.time), event.isBest);
        break;
      case 'invalid':
        this.show('Lap invalid – missed a checkpoint');
        break;
    }
  }

  /** `sticky` messages stay until replaced or hidden. */
  show(text: string, highlight = false, sticky = false): void {
    this.toast.textContent = text;
    this.toast.classList.toggle('best', highlight);
    this.toast.classList.add('visible');
    window.clearTimeout(this.toastTimer);
    if (!sticky) this.toastTimer = window.setTimeout(() => this.hideMessage(), 2200);
  }

  hideMessage(): void {
    this.toast.classList.remove('visible');
  }
}

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing HUD element #${id}`);
  return node;
}
