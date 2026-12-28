# Racing Sim

A browser-based 3D racing simulator: physics-driven car handling, lap timing with a ghost of your best lap, and real-time multiplayer. Runs in any modern browser, nothing to install.

**[Play it in your browser](https://racing-sim-kappa.vercel.app)** (desktop with a keyboard)

[![Four cars in a multiplayer room](docs/screenshot.jpg)](https://racing-sim-kappa.vercel.app)

> **Status:** stage 3 in progress – multiplayer rooms for up to 8 players, on top of an F1-style car with custom tyre physics, a synthesised V12, four photorealistic circuits, lap timing, a best-lap ghost and a TV-style replay.

## Tech stack

| Area      | Choice                                   |
| --------- | ---------------------------------------- |
| Language  | TypeScript                               |
| Build     | Vite                                     |
| Rendering | Three.js, custom GLSL, HDR post-processing |
| Physics   | Rapier (WASM) rigid body + custom suspension & tyre model |
| Server    | Node.js + WebSockets (`ws`)              |
| Tests     | Vitest                                   |
| Hosting   | Vercel (game), Render (multiplayer server) |

## Getting started

Requires Node.js 22+.

```bash
npm install
npm run dev
```

Open http://localhost:5173. This starts both the game (Vite) and the multiplayer server (port 8787).

| Key            | Action        |
| -------------- | ------------- |
| W / ↑          | Throttle      |
| S / ↓          | Brake (hold at a standstill to reverse) |
| A D / ← →      | Steer         |
| Space          | Handbrake     |
| R              | Reset car     |
| G              | Show / hide the ghost (remembered) |
| T              | Replay of the last lap from TV cameras (again to return) |
| M (or 🔊 button) | Sound on / off (remembered) |

Other scripts: `npm test`, `npm run typecheck`, `npm run build`. After a build, `npm start` serves the game and multiplayer from one Node process (`PORT`, default 8787).

**Tracks:** *Track* in the top right corner opens the list with pictures, maps, lengths and your best laps. Best times and ghosts are kept per track.

| Track | Length | Place | Character |
| --- | --- | --- | --- |
| Main Circuit | 1.7 km | Green parkland on a bright day, big grandstand | A bit of everything: hairpin, fast sweeps and a chicane |
| Pinewood Ring | 2.6 km | Misty mountain forest, damp road, timber lodge | Long, fast and flowing |
| Dry Creek | 1.1 km | Red desert among table mountains, rally camp | Short and twisty, with the walls right next to you |
| Eastfield Airfield | 2.4 km | Old airfield at sunset, hangars and control tower | Wide runways: flat out, then hard on the brakes |

**Multiplayer:** click *Multiplayer*, create a room and send the invite link. Everyone in the room sees each other on track and the room's best laps. The host can move the whole room to another track. Cars don't collide.

## Project structure

```
client/                 browser game (Vite app)
  src/main.ts           entry point: loads assets and Rapier WASM, starts the game
  src/game/
    Game.ts             renderer, scene, fixed-step game loop
    Car.ts              chassis body, raycast suspension, anti-roll bars, steering assist, aero
    Tyre.ts             slip-angle tyre model, friction ellipse, TC / ABS (pure logic)
    CarModel.ts         visual single-seater built from lofted sections and airfoils (no external models)
    Drivetrain.ts       engine torque curve + automatic sequential gearbox (pure logic)
    EngineAudio.ts      AudioContext + worklet setup, feeds the car state to the synth
    audio/engineSynth.ts  physically inspired V12 synthesis (pure DSP)
    audio/engine.worklet.ts  AudioWorklet wrapper running the synth on the audio thread
    Track.ts            spline-based circuit: samples, wall colliders, track queries
    trackLayout.ts      turns a track's control points into centre-line samples (pure logic)
    TrackPicker.ts      dialog with track maps and your best laps
    LapTimer.ts         checkpoint-validated lap timing, best lap in localStorage
    GhostLap.ts         ghost recording, interpolated playback, split times, storage format (pure logic)
    GhostCar.ts         translucent ghost model (merged mesh, depth pre-pass)
    Replay.ts           plays a recorded lap; works out pedals, gear and rpm from its motion
    ReplayDirector.ts   places trackside cameras, cuts the lap into shots, drives the camera
    Hud.ts              speed, gear, rpm, shift lights, lap times, gap to the ghost
    ChaseCamera.ts      third-person camera: heading lag, speed/acceleration FOV, pull-back, shake
    Input.ts            keyboard -> normalised controls
    net/Session.ts      connection to a room: join, reconnect, clock sync
    net/RemoteMotion.ts turns late, uneven network states into smooth motion (pure logic)
    net/RemoteCar.ts    another player's car and name tag
    net/Multiplayer.ts  connects the session with the game; RoomPanel.ts is its UI
    config.ts           physics and tuning constants
    gfx/assets.ts       texture / HDR loading
    gfx/themes.ts       what each place looks like: sky, light, ground, plants, buildings
    gfx/environment.ts  sky dome, sun, image-based light, haze
    gfx/PostProcessing.ts  motion blur, bloom, tone mapping, film look
    gfx/trackSurface.ts road, curbs, ground, gravel and their shaders; racing-line analysis
    gfx/trackside.ts    barriers, tyre stacks, fences, start gantries
    gfx/startSite.ts    stands, pits, lodge, desert camp, hangars and control tower
    gfx/scenery.ts      trees and other plants (photo billboards)
    gfx/terrain.ts      procedural hills, mountains and mesas on the horizon
    gfx/build.ts        merges simple shapes into a few draw calls
    gfx/shaderUtils.ts  helpers for extending built-in materials with GLSL
  public/assets/        CC0 textures and sky (sources in CREDITS.md)
```

```
shared/                 used by both sides: message types, validation, limits
  src/tracks.ts         the circuits: control points, width, run-off, surroundings
server/                 multiplayer server
  src/Room.ts           players, reconnects, lap checks (no sockets or timers, easy to test)
  src/server.ts         HTTP + WebSocket server, rooms, heartbeat, rate limiting
```

## Architecture notes

- **Fixed timestep.** Physics runs at a constant 120 Hz using an accumulator, independent of display refresh rate. This keeps handling identical on 60 Hz and 144 Hz screens, and later makes ghost replays and networking deterministic enough to reason about.
- **Physics owns the state.** Rapier rigid bodies are the source of truth; Three.js objects are synced from them once per rendered frame.
- **Vehicle model.** Rapier only integrates one rigid body (the chassis) and handles wall collisions; everything else is custom. Each wheel casts a ray for its spring-damper suspension; anti-roll bars move load between left and right. Physics runs at 120 Hz so the stiff tyre forces stay stable.
- **Tyre model.** Lateral force follows a simplified Pacejka magic formula of the slip angle (peak at ~6°, gentle fall-off beyond), with load sensitivity, so weight transfer changes the balance. Drive/brake and cornering share one friction ellipse: brake hard in a corner and the car understeers. Each wheel looks up the surface under it, so grass has less grip and more drag.
- **Engine and gearbox.** A V12 torque curve (peak 560 Nm, limiter 9200 rpm) drives the rear wheels through a 7-speed gearbox. Shifting copies race-car logic: upshift near the limiter with a 60 ms torque cut, early downshifts under braking (each one a rev-matched blip), kickdown on throttle, a slipping clutch for launches. `Drivetrain` has no Three.js/Rapier dependencies, so it can be unit-tested.
- **Assists and aero.** Traction control and ABS trim the longitudinal force so the tyres keep some cornering grip. Downforce grows with v² and is split between the axles, so the car grips harder at speed (≈1.9 g at 100 km/h, ≈2.5 g at 180 km/h); braking peaks at ~3 g from 200 km/h (100–0 km/h in 21 m).
- **Procedural engine sound.** No audio files. An AudioWorklet synthesises the engine sample by sample: the crankshaft fires 12 cylinders (6 per revolution), each firing is an exhaust pressure pulse plus combustion noise, with per-cylinder and per-firing variation; each bank's pulses go through its own exhaust pipe (delay line with a reflection). On top: intake roar, straight-cut gearbox whine, ignition cut on upshifts and at the limiter, rev-matching blips and overrun pops. The DSP core has no Web Audio dependency, so it can be rendered offline. Audio pauses whenever the game tab is hidden or the window loses focus.
- **Steering assist.** Keys are digital, so the input is ramped (faster when parking, gentler at 200 km/h). At speed the front wheels are aimed at their peak-grip angle measured from the car's actual direction of travel: full lock always gives the most cornering force, and in a slide the wheels countersteer by themselves.
- **Sense of speed.** The camera pulls back under acceleration and closes in under braking (FOV follows) and vibrates slightly at speed. Everything except the player's car gets per-pixel motion blur, reconstructed from the depth buffer and the previous camera matrix.
- **Lighting.** Each track has its own photographed sky, and it drives everything: the visible dome, reflections and ambient light, plus a directional sun matched to the same photo. Frames are rendered in HDR and tone mapped at the end.
- **Surfaces.** The road shader knows its position on the track: rubber builds up along a computed racing line, skid marks appear in braking zones, and paving seams, dust and worn paint hide the texture tiling. Gravel traps and tyre stacks are placed on the outside of tight corners automatically.
- **Performance.** Trees, tyres and spectators are instanced, only the 3D scene is multisampled, bloom runs at half resolution, all tracks share the same compiled shaders, and the render resolution drops automatically if the frame rate does.
- **Track from a spline.** The circuit is a closed Catmull-Rom spline sampled every 2 m. The same samples generate the road mesh, curbs (where the corner radius is small), barriers and their colliders, and answer "where on the track is the car?" for lap timing and surface grip. A new circuit is therefore only data: a list of points plus width, run-off and one of four themes. Tests check that it can be built (corners wider than their walls, no overlapping roads, room for the pits and grandstand).
- **Lap timing.** Time advances in fixed physics steps, so it is frame-rate independent. A lap only counts after passing all checkpoints in order.
- **Ghost lap.** The fastest lap is recorded at 30 poses per second and played back with interpolation, so it needs no physics. The lap time at every track sample (each 2 m) is stored too; comparing at the same place on the track, not at the same moment, gives the live gap shown in the HUD. A lap is ~80 KB in localStorage and is validated on load.
- **Lap replay.** The replay reuses the ghost recording. Camera positions are generated for any circuit: candidates along both sides of the track are kept with the stretch of road they can see past barriers and fences, and the director picks the ones where the car approaches, passes and leaves, mixed with onboard, helicopter and tracking shots. Pedals, gear and rpm aren't recorded; they are reconstructed from the car's acceleration through the same `Drivetrain`. Physics stands still meanwhile, so the interrupted lap continues exactly where it stopped.
- **Multiplayer model.** Each client simulates its own car and sends its state 30 times a second; the server validates it and passes it on. Steering therefore never waits for the network. The price is that cars can't collide fairly (every player sees the others slightly in the past), so they turn see-through and pass through each other.
- **Smooth remote cars.** Clocks are synchronised with pings. Other cars are shown 60–400 ms in the past, depending on the connection, interpolated with a Hermite curve that respects their velocities; short gaps are bridged by extrapolation. Tests run it against simulated jitter and packet loss.
- **Trust.** The client measures laps, but the server accepts only what the driven distance and elapsed time allow on the room's track. This stops invented lap times, not a determined cheater, who could still send fake positions. All input is validated, message rate and size are limited.
- **Lost connections.** A player's place, colours and best lap are kept for 30 seconds; the client reconnects by itself, also after a page reload.

## Deployment

The game is static files on Vercel (`vercel.json`); the multiplayer server is a small Node process on Render (`render.yaml`), because it keeps rooms in memory and connections open for as long as people play. The two find each other through the build-time variable `VITE_SERVER_URL` (`wss://<server>/ws`). Without it the game expects the server on its own host.

Render's free plan stops an idle server and needs about a minute to start it again. The game wakes it as soon as the page opens, and keeps trying to connect meanwhile. Driving alone never needs the server.

## Roadmap

- [x] **Stage 1 – Driving:** project skeleton, box car, flat track, keyboard controls, chase camera
- [ ] **Stage 2 – Physics & track:** ~~grip tuning, walls, start line, lap timing, best-lap ghost, TV replay~~, demo video
- [ ] **Stage 3 – Multiplayer:** ~~Node.js server, rooms, several players, room leaderboard~~, synchronised race start
- [ ] **Stage 4 – AI opponent** *(optional)*
- [ ] **Stage 5 – Polish:** ~~public deployment~~, more tests, CI pipeline, demo video

## Credits

Sky and surface textures: [Poly Haven](https://polyhaven.com) (CC0), see [CREDITS.md](client/public/assets/CREDITS.md). The car, circuit, buildings and engine sound are generated in code.
