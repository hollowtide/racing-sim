import workletUrl from './audio/engine.worklet.ts?worker&url';
import type { EngineMessage } from './audio/engine.worklet';
import type { EngineSoundState } from './audio/engineSynth';
import { AUDIO } from './config';

/** The mute choice is remembered between visits. */
const MUTE_KEY = 'racing-sim:muted';

/**
 * Engine sound output. The sound itself is synthesised on the audio thread
 * (see audio/engineSynth.ts); this class owns the AudioContext and feeds it the car state.
 */
export class EngineAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  /** Loudness at the listener (distance to the camera), separate from mute. */
  private listener: GainNode | null = null;
  private node: AudioWorkletNode | null = null;
  private muted = localStorage.getItem(MUTE_KEY) === '1';

  get isMuted(): boolean {
    return this.muted;
  }

  /** Must be called from a user gesture (browser autoplay policy). Safe to call repeatedly. */
  start(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : AUDIO.masterVolume;
    master.connect(ctx.destination);
    this.master = master;
    const listener = ctx.createGain();
    listener.connect(master);
    this.listener = listener;

    ctx.audioWorklet
      .addModule(workletUrl)
      .then(() => {
        this.node = new AudioWorkletNode(ctx, 'v12-engine', { numberOfInputs: 0, outputChannelCount: [2] });
        this.node.connect(listener);
      })
      .catch((err: unknown) => console.error('Engine sound failed to start', err));
  }

  /**
   * Pause the audio while the game isn't in front (background tab, other window focused),
   * so the engine never keeps droning on its own. Only resumes a context the player started.
   */
  setActive(active: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (active) void ctx.resume();
    else void ctx.suspend();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : AUDIO.masterVolume, this.ctx.currentTime, 0.05);
    return this.muted;
  }

  /** 1 = right behind the car (normal driving), 0 = silent. */
  setLoudness(value: number): void {
    if (this.ctx && this.listener) this.listener.gain.setTargetAtTime(value, this.ctx.currentTime, 0.03);
  }

  update(state: EngineSoundState, shifts: ReadonlyArray<'upshift' | 'downshift'>): void {
    const node = this.node;
    if (!node) return;
    node.port.postMessage({ type: 'state', state } satisfies EngineMessage);
    for (const event of shifts) node.port.postMessage({ type: 'event', event } satisfies EngineMessage);
  }
}
