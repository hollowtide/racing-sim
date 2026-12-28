/**
 * AudioWorklet wrapper around EngineSynth. Runs on the audio thread; the game sends
 * state updates and shift events through the message port.
 */
import { EngineSynth, type EngineSoundEvent, type EngineSoundState } from './engineSynth';

// AudioWorkletGlobalScope isn't part of TypeScript's DOM lib.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

export type EngineMessage = { type: 'state'; state: EngineSoundState } | { type: 'event'; event: EngineSoundEvent };

class EngineProcessor extends AudioWorkletProcessor {
  private readonly synth = new EngineSynth(sampleRate);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<EngineMessage>) => {
      if (e.data.type === 'state') this.synth.setState(e.data.state);
      else this.synth.event(e.data.event);
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0];
    this.synth.render(left, right ?? new Float32Array(left.length));
    return true;
  }
}

registerProcessor('v12-engine', EngineProcessor);
