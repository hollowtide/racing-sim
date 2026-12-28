export interface TrackLayout {
  /** Used as the key for stored best laps. */
  id: string;
  name: string;
  /** Road width (m). */
  width: number;
  /**
   * Centre-line control points [x, z] in metres, in driving order.
   * The first point is the start/finish line. A closed Catmull-Rom spline runs through them.
   */
  points: ReadonlyArray<readonly [number, number]>;
}

/**
 * ~2 km clockwise circuit: long start straight into a right-hand hairpin, a flowing
 * left sweeper, a fast right-hand loop, esses, and a chicane before the last corner.
 */
export const MAIN_CIRCUIT: TrackLayout = {
  id: 'main-v2',
  name: 'Main Circuit',
  width: 12,
  points: [
    [0, 0],
    [180, 0],
    [260, 0],
    [300, 20],
    [305, 60],
    [275, 80],
    [220, 75],
    [170, 95],
    [140, 140],
    [150, 200],
    [200, 240],
    [260, 250],
    [300, 280],
    [280, 330],
    [220, 340],
    [120, 320],
    [60, 280],
    [20, 300],
    [-40, 340],
    [-110, 320],
    [-140, 260],
    [-120, 190],
    [-150, 130],
    [-160, 60],
    [-120, 10],
    [-60, 0],
  ],
};
