export type LapEvent =
  | { type: 'started' }
  | { type: 'completed'; time: number; isBest: boolean }
  /** Crossed the line without passing every checkpoint (e.g. drove backwards). */
  | { type: 'invalid' };

/**
 * Lap timing driven by the car's position along the track (sample index).
 * Time advances by the fixed physics step, so it does not depend on frame rate.
 * A lap only counts if all checkpoints were passed in order.
 */
export class LapTimer {
  running = false;
  current = 0;
  last: number | null = null;
  best: number | null;
  lap = 0;

  private readonly checkpoints: number[];
  private nextCheckpoint = 0;
  private prevIndex = -1;

  constructor(
    private readonly sampleCount: number,
    private readonly storageKey: string,
    checkpointCount = 3,
  ) {
    this.checkpoints = Array.from(
      { length: checkpointCount },
      (_, i) => Math.round(((i + 1) / (checkpointCount + 1)) * sampleCount),
    );
    this.best = storedBest(storageKey);
  }

  /** Call once per physics step with the car's current track sample index. */
  step(index: number, dt: number): LapEvent | null {
    const n = this.sampleCount;
    let event: LapEvent | null = null;
    if (this.running) this.current += dt;

    if (this.prevIndex >= 0) {
      const crossedForward = this.prevIndex > n * 0.75 && index < n * 0.25;
      const crossedBackward = this.prevIndex < n * 0.25 && index > n * 0.75;

      if (crossedForward) {
        if (this.running && this.nextCheckpoint === this.checkpoints.length) {
          event = this.complete();
        } else {
          event = this.running ? { type: 'invalid' } : { type: 'started' };
        }
        this.startLap();
      } else if (crossedBackward) {
        this.running = false;
        this.current = 0;
      }

      // Checkpoints must be hit in order; a small window tolerates any frame rate.
      const cp = this.checkpoints[this.nextCheckpoint];
      if (this.running && cp !== undefined && index >= cp && index < cp + n * 0.1) {
        this.nextCheckpoint++;
      }
    }

    this.prevIndex = index;
    return event;
  }

  /** After a car reset: stop the clock until the line is crossed again. */
  reset(): void {
    this.running = false;
    this.current = 0;
    this.prevIndex = -1;
    this.nextCheckpoint = 0;
  }

  private startLap(): void {
    this.running = true;
    this.current = 0;
    this.nextCheckpoint = 0;
  }

  private complete(): LapEvent {
    const time = this.current;
    const isBest = this.best === null || time < this.best;
    this.last = time;
    this.lap++;
    if (isBest) {
      this.best = time;
      localStorage.setItem(this.storageKey, String(time));
    }
    return { type: 'completed', time, isBest };
  }
}

export function storedBest(storageKey: string): number | null {
  const stored = Number(localStorage.getItem(storageKey));
  return stored > 0 ? stored : null;
}

/** 83.456 -> "1:23.456" */
export function formatLapTime(seconds: number | null): string {
  if (seconds === null) return '-:--.---';
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
