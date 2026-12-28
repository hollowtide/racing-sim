import RAPIER from '@dimforge/rapier3d-compat';
import { DEFAULT_TRACK, findTrack, type TrackLayout } from '@racing-sim/shared';
import * as THREE from 'three';
import { Car } from './Car';
import { DEFAULT_LIVERY } from './CarModel';
import { ChaseCamera } from './ChaseCamera';
import { ENGINE, GEARBOX, GRAVITY, PHYSICS_DT } from './config';
import { EngineAudio } from './EngineAudio';
import type { Assets } from './gfx/assets';
import { Environment } from './gfx/environment';
import { THEMES } from './gfx/themes';
import { PostProcessing } from './gfx/PostProcessing';
import { GhostCar } from './GhostCar';
import { GhostLap, GhostRecorder, type GhostPose } from './GhostLap';
import { Hud } from './Hud';
import { KeyboardInput } from './Input';
import { Multiplayer } from './net/Multiplayer';
import { LapTimer, storedBest, type LapEvent } from './LapTimer';
import { Replay } from './Replay';
import { findSites, ReplayDirector } from './ReplayDirector';
import { Track } from './Track';
import { TrackPicker } from './TrackPicker';

const TRACK_KEY = 'racing-sim:track';
const bestKey = (track: TrackLayout) => `racing-sim:best:${track.id}`;
const GHOST_HIDDEN_KEY = 'racing-sim:ghost-hidden';
/** Speed of sound (m/s), for the Doppler shift heard from trackside cameras. */
const SOUND_SPEED = 343;
/** Rendering scale: beyond the maximum, extra pixels cost a lot and show little. */
const MAX_PIXEL_RATIO = 1.5;
const MIN_PIXEL_RATIO = 0.8;
/** Slower than this on average (s) and the resolution is lowered a step. */
const SLOW_FRAME = 1 / 54;

export class Game {
  readonly world: RAPIER.World;
  readonly car: Car;
  track!: Track;
  lapTimer!: LapTimer;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly environment: Environment;
  private readonly post: PostProcessing;
  private readonly chase: ChaseCamera;
  private readonly input = new KeyboardInput();
  private readonly hud = new Hud(GEARBOX.upshiftRpm, ENGINE.maxRpm);
  private readonly audio = new EngineAudio();

  private readonly ghostCar: GhostCar;
  private recorder!: GhostRecorder;
  /** Fastest recorded lap. Kept apart from the best time, which may have no recording. */
  private ghost: GhostLap | null = null;
  private ghostHidden = localStorage.getItem(GHOST_HIDDEN_KEY) === '1';
  /** Seconds behind (+) / ahead of (−) the ghost at the last track sample reached. */
  private ghostDelta: number | null = null;
  private readonly pose: GhostPose = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, steer: 0, braking: false };

  /** Last completed lap, for the replay (the ghost is always the fastest one). */
  private lastLap: GhostLap | null = null;
  private replay: { player: Replay; director: ReplayDirector; cameraDistance: number } | null = null;
  /** Trackside camera positions, worked out when first needed. */
  private replaySites: ReturnType<typeof findSites> | null = null;
  /** After a replay the car is still in the middle of its lap: wait until the player is ready. */
  private waitingForPlayer = false;

  private readonly multiplayer: Multiplayer;
  private readonly picker = new TrackPicker(
    () => {
      const host = this.multiplayer.host;
      return {
        current: this.track.layout,
        best: (track) => storedBest(bestKey(track)),
        locked: host && !host.isSelf ? `Only the host (${host.name}) can change the track in this room.` : null,
      };
    },
    (track) => this.chooseTrack(track),
  );
  /** Our place on the starting grid of a multiplayer room. */
  private gridSlot: number | null = null;

  private pixelRatio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
  private measured = { time: 0, frames: 0 };

  private accumulator = 0;
  private lastTime = 0;
  /** Car's track sample index from the previous physics step (-1 = unknown). */
  private trackIndex = -1;

  constructor(
    private readonly container: HTMLElement,
    private readonly assets: Assets,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' }); // MSAA happens in the HDR target
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.environment = new Environment(this.scene, this.renderer, assets);

    this.world = new RAPIER.World({ x: 0, y: GRAVITY, z: 0 });
    this.world.timestep = PHYSICS_DT;

    this.buildTrack(findTrack(localStorage.getItem(TRACK_KEY)) ?? DEFAULT_TRACK);
    this.car = new Car(this.world, this.scene, this.track.spawn);
    this.ghostCar = new GhostCar(this.scene);

    this.chase = new ChaseCamera(new THREE.PerspectiveCamera(62, 1, 0.4, 3000));
    this.post = new PostProcessing(this.renderer, this.scene, this.chase.camera);

    window.addEventListener('resize', this.resize);
    this.resize();

    this.multiplayer = new Multiplayer(this.scene, {
      enter: (slot, livery, layout) => {
        this.gridSlot = slot;
        this.car.setLivery(livery);
        this.setTrack(layout);
      },
      exit: () => {
        this.gridSlot = null;
        this.car.setLivery(DEFAULT_LIVERY);
        this.car.setSpawn(this.track.spawn);
      },
      setTrack: (layout) => {
        this.setTrack(layout);
        this.hud.show(`New track: ${layout.name}`);
      },
      currentTrack: () => this.track.layout,
      message: (text) => this.hud.show(text),
    });

    // Browsers only allow audio after a user gesture.
    const unlockAudio = () => this.audio.start();
    window.addEventListener('keydown', unlockAudio);
    window.addEventListener('pointerdown', unlockAudio);
    this.hud.setMuted(this.audio.isMuted);
    // Silence when the game is in the background.
    const updateActive = () => this.audio.setActive(document.visibilityState === 'visible' && document.hasFocus());
    document.addEventListener('visibilitychange', updateActive);
    window.addEventListener('blur', updateActive);
    window.addEventListener('focus', updateActive);
    this.hud.onMuteClick(() => this.toggleMute());
  }

  private buildTrack(layout: TrackLayout): void {
    this.track = new Track(this.world, this.scene, this.assets, layout);
    this.environment.setTheme(THEMES[layout.theme]);
    const samples = this.track.samples.length;
    this.lapTimer = new LapTimer(samples, bestKey(layout));
    this.recorder = new GhostRecorder(samples);
    this.ghost = GhostLap.parse(localStorage.getItem(this.ghostKey), samples);
    this.picker.setCurrent(layout);
  }

  private chooseTrack(layout: TrackLayout): void {
    localStorage.setItem(TRACK_KEY, layout.id);
    if (this.multiplayer.host) {
      this.multiplayer.requestTrack(layout);
      return;
    }
    this.setTrack(layout); // the start banner shows its name
  }

  private get ghostKey(): string {
    return `racing-sim:ghost:${this.track.layout.id}`;
  }

  /** Put the car on the start of a track, replacing the current one if it is different. */
  setTrack(layout: TrackLayout): void {
    this.stopReplay();
    this.hud.hideMessage();
    if (layout !== this.track.layout) {
      this.track.dispose();
      this.buildTrack(layout);
      this.lastLap = null;
      this.replaySites = null;
    }
    this.car.setSpawn(this.gridSlot === null ? this.track.spawn : this.track.gridSlot(this.gridSlot));
    this.resetCar();
  }

  start(): void {
    this.car.syncVisuals();
    this.lastTime = performance.now();
    this.renderer.setAnimationLoop(this.frame);
  }

  /** One fixed physics step. Public so it can be driven headlessly (tests, tuning). */
  step(controls: ReturnType<KeyboardInput['read']>): void {
    const loc = this.track.locate(this.car.bodyPosition, this.trackIndex);
    this.trackIndex = loc.index;

    this.car.update(controls, PHYSICS_DT, (p) => this.track.gripAt(p, loc.index));
    this.world.step();

    const event = this.lapTimer.step(loc.index, PHYSICS_DT);
    if (event) this.hud.onLapEvent(event);
    this.stepGhost(event, loc.index);
  }

  /** Record the current lap and compare it with the ghost. */
  private stepGhost(event: LapEvent | null, index: number): void {
    const p = this.car.bodyPosition;
    const r = this.car.bodyRotation;
    const pose = this.pose;
    pose.x = p.x;
    pose.y = p.y;
    pose.z = p.z;
    pose.qx = r.x;
    pose.qy = r.y;
    pose.qz = r.z;
    pose.qw = r.w;
    pose.steer = this.car.steerAngle;
    pose.braking = this.car.braking;

    if (event?.type === 'completed') {
      this.multiplayer.sendLap(event.time);
      const lap = this.recorder.finish(event.time, pose);
      if (lap) this.lastLap = lap;
      if (lap && (!this.ghost || lap.time < this.ghost.time)) this.saveGhost(lap);
    }
    // Every event means a new lap has just started.
    if (event) {
      this.recorder.begin();
      this.ghostDelta = null;
    }
    if (!this.lapTimer.running) {
      this.recorder.cancel();
      this.ghostDelta = null;
      return;
    }
    const advanced = this.recorder.step(this.lapTimer.current, index, pose);
    if (advanced && this.ghost && index > 0) this.ghostDelta = this.lapTimer.current - this.ghost.splits[index];
  }

  private saveGhost(lap: GhostLap): void {
    this.ghost = lap;
    try {
      localStorage.setItem(this.ghostKey, lap.serialize());
    } catch (err) {
      // Storage full or blocked: the ghost still works until the page is closed.
      console.warn('Could not save the ghost lap', err);
    }
  }

  private updateGhostCar(): void {
    const visible =
      !this.ghostHidden && this.lapTimer.running && this.ghost !== null && this.ghost.sample(this.lapTimer.current, this.pose);
    if (visible) this.ghostCar.show(this.pose, this.car.position);
    else this.ghostCar.hide();
  }

  toggleGhost(): void {
    this.ghostHidden = !this.ghostHidden;
    localStorage.setItem(GHOST_HIDDEN_KEY, this.ghostHidden ? '1' : '0');
    this.hud.show(this.ghostHidden ? 'Ghost off' : 'Ghost on');
  }

  /** Pause driving and show the last lap (or the fastest saved one) from TV cameras. */
  toggleReplay(): void {
    if (this.replay) {
      this.stopReplay();
      return;
    }
    const lap = this.lastLap ?? this.ghost;
    if (!lap) {
      this.hud.show('Finish a lap first');
      return;
    }
    this.replaySites ??= findSites(this.track);
    const player = new Replay(lap);
    this.replay = { player, director: new ReplayDirector(player.motion, this.track, this.replaySites), cameraDistance: 0 };
    this.ghostCar.hide();
    this.multiplayer.hide();
    this.hud.setReplay(true);
  }

  private stopReplay(): void {
    if (!this.replay) return;
    this.replay = null;
    this.hud.setReplay(false);
    this.chase.release();
    this.post.cut();
    this.waitingForPlayer = Math.abs(this.car.speed) > 1;
    if (this.waitingForPlayer) this.hud.show('Press gas to continue', false, true);
  }

  toggleMute(): void {
    const muted = this.audio.toggleMute();
    this.hud.setMuted(muted);
    this.hud.show(muted ? 'Sound off' : 'Sound on');
  }

  resetCar(): void {
    this.car.reset();
    this.chase.snap();
    this.post.cut();
    this.lapTimer.reset();
    this.recorder.cancel();
    this.ghostDelta = null;
    this.trackIndex = -1;
    this.waitingForPlayer = false;
  }

  /** One rendered frame of the replay; physics and the lap timer stand still. */
  private replayFrame(dt: number): void {
    const { player, director } = this.replay!;
    if (!player.advance(dt)) {
      this.stopReplay();
      return;
    }
    this.car.showPose(player.pose, player.speed, player.distance);
    const camera = this.chase.camera;
    const cut = director.update(player.time, camera);
    if (cut) this.post.cut();
    this.environment.update(camera, this.car.position);

    // Sound as heard by the camera: quieter with distance, pitch shifted by the closing speed.
    const distance = camera.position.distanceTo(this.car.position);
    const closing = cut || dt <= 0 ? 0 : (this.replay!.cameraDistance - distance) / dt;
    this.replay!.cameraDistance = distance;
    const doppler = SOUND_SPEED / (SOUND_SPEED - THREE.MathUtils.clamp(closing, -80, 80));
    this.audio.setLoudness(Math.min(1, 12 / Math.max(distance, 1)) ** 0.8);
    const { drivetrain } = player;
    this.audio.update(
      { rpm: drivetrain.rpm * doppler, load: player.engineLoad, cut: drivetrain.ignitionCut, speed: player.speed },
      player.takeShiftEvents(),
    );
    this.hud.updateReplay(player.speed, drivetrain, player.time, player.motion.duration);
  }

  private readonly frame = (now: number): void => {
    // Clamp so a background tab doesn't trigger hundreds of catch-up steps.
    const dt = Math.min((now - this.lastTime) / 1000, 0.1);
    this.lastTime = now;

    const controls = this.input.read();
    if (controls.reset) {
      this.stopReplay();
      this.resetCar();
      this.hud.hideMessage();
    }
    if (controls.toggleReplay) this.toggleReplay();
    if (controls.toggleMute) this.toggleMute();
    if (controls.toggleGhost) this.toggleGhost();

    if (this.replay) this.replayFrame(dt);
    // Not `else`: when the replay ends, this same frame already shows the game again.
    if (!this.replay) this.driveFrame(controls, dt);
    this.post.render(dt);
    this.adaptResolution(dt);
  };

  private driveFrame(controls: ReturnType<KeyboardInput['read']>, dt: number): void {
    if (this.waitingForPlayer && (controls.throttle || controls.brake || controls.steer || controls.handbrake)) {
      this.waitingForPlayer = false;
      this.hud.hideMessage();
    }
    this.accumulator = this.waitingForPlayer ? 0 : this.accumulator + dt;
    while (this.accumulator >= PHYSICS_DT) {
      this.step(controls);
      this.accumulator -= PHYSICS_DT;
    }

    this.car.syncVisuals();
    if (this.car.position.y < -20) this.resetCar();
    this.updateGhostCar();
    this.chase.update(this.car, dt);
    this.environment.update(this.chase.camera, this.car.position);
    // Not while waiting: to the others a paused car simply isn't there.
    if (!this.waitingForPlayer) this.multiplayer.sendState(this.car, this.accumulator);
    this.multiplayer.update(this.chase.camera, this.car.position);

    const drivetrain = this.car.drivetrain;
    this.audio.setLoudness(this.waitingForPlayer ? 0 : 1);
    this.audio.update(
      { rpm: drivetrain.rpm, load: this.car.engineLoad, cut: drivetrain.ignitionCut, speed: Math.abs(this.car.speed) },
      this.car.takeShiftEvents(),
    );
    this.hud.update(this.car.speed, this.car.drivetrain, this.lapTimer, this.ghostDelta);
  }

  /** Trade sharpness for smoothness on slower machines. */
  private adaptResolution(dt: number): void {
    const m = this.measured;
    // Long gaps are loading hiccups or a background tab, not a slow GPU.
    if (dt > 0.08 || !document.hasFocus()) {
      m.time = m.frames = 0;
      return;
    }
    m.time += dt;
    if (++m.frames < 90) return;
    if (m.time / m.frames > SLOW_FRAME && this.pixelRatio > MIN_PIXEL_RATIO) {
      this.pixelRatio = Math.max(MIN_PIXEL_RATIO, this.pixelRatio - 0.15);
      this.resize();
    }
    m.time = m.frames = 0;
  }

  private readonly resize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h);
    this.post.setSize(w, h, this.pixelRatio);
    this.chase.camera.aspect = w / h;
    this.chase.camera.updateProjectionMatrix();
  };
}
