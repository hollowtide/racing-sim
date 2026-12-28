export interface Controls {
  /** 0..1 */
  throttle: number;
  /** 0..1, also used for reverse when the car is (almost) stopped. */
  brake: number;
  /** -1 (right) .. 1 (left) */
  steer: number;
  handbrake: boolean;
  /** True once per key press. */
  reset: boolean;
  /** True once per key press. */
  toggleMute: boolean;
  /** True once per key press. */
  toggleGhost: boolean;
  /** True once per key press. */
  toggleReplay: boolean;
}

const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyM', 'KeyG', 'KeyT',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space',
]);

export class KeyboardInput {
  private readonly pressed = new Set<string>();
  private resetQueued = false;
  private muteQueued = false;
  private ghostQueued = false;
  private replayQueued = false;

  constructor(target: Window = window) {
    target.addEventListener('keydown', (e) => {
      if (!GAME_KEYS.has(e.code)) return;
      // Typing in a form, or using the browser's shortcuts, isn't driving.
      if (e.metaKey || e.ctrlKey || (e.target instanceof Element && e.target.closest('dialog'))) return;
      e.preventDefault();
      if (e.code === 'KeyR' && !e.repeat) this.resetQueued = true;
      if (e.code === 'KeyM' && !e.repeat) this.muteQueued = true;
      if (e.code === 'KeyG' && !e.repeat) this.ghostQueued = true;
      if (e.code === 'KeyT' && !e.repeat) this.replayQueued = true;
      this.pressed.add(e.code);
    });
    target.addEventListener('keyup', (e) => this.pressed.delete(e.code));
    // Avoid "stuck" keys when the tab loses focus.
    target.addEventListener('blur', () => this.pressed.clear());
  }

  read(): Controls {
    const down = (...codes: string[]) => codes.some((c) => this.pressed.has(c));
    const reset = this.resetQueued;
    const toggleMute = this.muteQueued;
    const toggleGhost = this.ghostQueued;
    const toggleReplay = this.replayQueued;
    this.resetQueued = false;
    this.muteQueued = false;
    this.ghostQueued = false;
    this.replayQueued = false;
    return {
      throttle: down('KeyW', 'ArrowUp') ? 1 : 0,
      brake: down('KeyS', 'ArrowDown') ? 1 : 0,
      steer: (down('KeyA', 'ArrowLeft') ? 1 : 0) - (down('KeyD', 'ArrowRight') ? 1 : 0),
      handbrake: down('Space'),
      reset,
      toggleMute,
      toggleGhost,
      toggleReplay,
    };
  }
}
