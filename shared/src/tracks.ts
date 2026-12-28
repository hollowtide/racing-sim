export type TrackTheme = 'meadow' | 'forest' | 'desert' | 'airfield';

export interface TrackLayout {
  /** Used in stored best laps and by the multiplayer server: never change it, except when the shape changes. */
  id: string;
  name: string;
  description: string;
  /** Road width (m). */
  width: number;
  /** Grass between the curbs and the walls (m). */
  runoff: number;
  /** What kind of place it is in: sky, light, ground, plants and buildings (see the client's gfx/themes.ts). */
  theme: TrackTheme;
  /**
   * Centre-line control points [x, z] in metres, in driving order. The first point is the
   * start/finish line, and the start straight must run along +X past the grandstand and pits.
   * A closed Catmull-Rom spline runs through them. The client's trackLayout.test.ts checks what the game relies on.
   */
  points: ReadonlyArray<readonly [number, number]>;
}

export const TRACKS: readonly TrackLayout[] = [
  {
    id: 'main-v2',
    name: 'Main Circuit',
    description: 'A bit of everything: hairpin, fast sweeps and a chicane',
    width: 12,
    runoff: 5,
    theme: 'meadow',
    points: [
      [0, 0], [180, 0], [260, 0], [300, 20], [305, 60], [275, 80], [220, 75], [170, 95],
      [140, 140], [150, 200], [200, 240], [260, 250], [300, 280], [280, 330], [220, 340], [120, 320],
      [60, 280], [20, 300], [-40, 340], [-110, 320], [-140, 260], [-120, 190], [-150, 130], [-160, 60],
      [-120, 10], [-60, 0],
    ],
  },
  {
    id: 'pinewood',
    name: 'Pinewood Ring',
    description: 'Long and fast, through a misty mountain forest',
    width: 14,
    runoff: 6,
    theme: 'forest',
    points: [
      [0, 0], [150, 0], [300, -5], [420, -40], [490, -130], [480, -240], [400, -310], [300, -330],
      [210, -290], [120, -250], [30, -275], [-20, -350], [-10, -440], [-30, -500], [-72, -515], [-105, -480],
      [-120, -415], [-170, -385], [-240, -415], [-315, -415], [-375, -355], [-420, -250], [-410, -130], [-330, -40],
      [-190, 0], [-90, 0],
    ],
  },
  {
    id: 'dry-creek',
    name: 'Dry Creek',
    description: 'Short and twisty, between concrete walls in a red desert',
    width: 10,
    runoff: 2.5,
    theme: 'desert',
    points: [
      [0, 0], [90, 0], [140, -3], [168, -28], [160, -60], [128, -74], [103, -95], [110, -127],
      [142, -143], [150, -175], [120, -197], [80, -187], [52, -153], [18, -138], [-14, -160], [-48, -185],
      [-88, -172], [-95, -132], [-62, -104], [-56, -70], [-86, -48], [-122, -52], [-152, -32], [-140, -4],
      [-90, 0], [-45, 0],
    ],
  },
  {
    id: 'eastfield',
    name: 'Eastfield Airfield',
    description: 'Wide old runways at sunset: flat out, then hard on the brakes',
    width: 18,
    runoff: 8,
    theme: 'airfield',
    points: [
      [0, 0], [200, 0], [400, 0], [440, 15], [450, 55], [425, 90], [380, 100], [250, 100],
      [215, 118], [200, 150], [215, 185], [255, 200], [400, 205], [445, 225], [455, 270], [430, 310],
      [380, 320], [200, 320], [50, 320], [10, 300], [-5, 260], [-30, 225], [-75, 215], [-130, 225],
      [-170, 260], [-215, 280], [-265, 265], [-285, 220], [-285, 120], [-270, 40], [-235, 8], [-180, 0],
      [-90, 0],
    ],
  },
];

export const DEFAULT_TRACK = TRACKS[0];

export function findTrack(id: unknown): TrackLayout | undefined {
  return TRACKS.find((t) => t.id === id);
}

/** Nobody can average more than this over a lap (m/s). */
const TOP_SPEED = 60;

/**
 * What a lap must respect to be believed (m, s). Straight lines between the control points are
 * a little shorter than the road, and cars cut corners on top of that.
 */
export function lapLimits({ points }: TrackLayout): { distance: number; time: number } {
  const outline = points.reduce((sum, [x, z], i) => {
    const [nx, nz] = points[(i + 1) % points.length];
    return sum + Math.hypot(nx - x, nz - z);
  }, 0);
  return { distance: outline * 0.88, time: outline / TOP_SPEED };
}
