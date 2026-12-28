import type { TrackTheme } from '@racing-sim/shared';
import * as THREE from 'three';

type RGB = readonly [number, number, number];

export type SkyName = 'partlyCloudy' | 'mist' | 'clear' | 'sunset';

export interface PlantKind {
  /** Cell of the photo atlas. */
  cell: number;
  /** Width / height of the photo and where the trunk stands (0..1 across). */
  aspect: number;
  trunk: number;
  /** Height range (m) and how common it is. */
  height: readonly [number, number];
  weight: number;
}

/** Everything around the road: a track's theme decides what kind of place it is in. */
export interface Theme {
  sky: {
    photo: SkyName;
    /** Brightness of the photo, and of the ambient light taken from it. */
    gain: number;
    ambient: number;
    /** 1 = colours as photographed. */
    saturation: number;
    /** Where the sun stands in the photo (degrees)... */
    sunAzimuth: number;
    /** ...and in the world: 0 = straight ahead at the start, 90 = to the right. */
    worldAzimuth: number;
    sunElevation: number;
    sunColor: RGB;
    sunIntensity: number;
    /** Sun disc and glare drawn over the photo; 0 = behind clouds, or bright enough in the photo. */
    glare: number;
    /** Colour of the haze, its density, and how high it climbs up the sky. */
    haze: RGB;
    fog: number;
    hazeTop: number;
  };
  road: {
    tint: RGB;
    /** 0 = dry, 1 = damp with shiny patches. */
    wet: number;
    /** 1 = concrete slabs with joints across the road. */
    slabs: number;
    dust: RGB;
    /** Curb colours. */
    curbs: readonly [RGB, RGB];
  };
  ground: {
    photo: 'grass' | 'moss' | 'sand';
    /** Two colours mixed in patches, and how far the balance moves towards the second one. */
    colors: readonly [RGB, RGB];
    balance: number;
    /** Share of the photo's own colours, and their tint. */
    natural: number;
    naturalTint: RGB;
    /** Gravel traps, and the bare strip along the road. */
    trap: RGB;
    verge: RGB;
  };
  plants: {
    atlas: 'trees' | 'desert';
    kinds: readonly PlantKind[];
    /** 0 = open field, 1 = clumps, more = dense growth. */
    density: number;
    /** Share of plants standing in a belt right behind the barriers. */
    belt: number;
    max: number;
    tint: RGB;
    shadow: number;
  };
  horizon: 'hills' | 'mountains' | 'mesas' | 'plain';
  barrier: 'steel' | 'concrete' | 'blocks';
  site: 'stadium' | 'timber' | 'desert' | 'airfield';
  /** Accent colour of the start gantry's banner. */
  accent: string;
}

/** Cells of the 4×2 tree atlas and the 4×1 desert atlas (see public/assets/CREDITS.md). */
const FIR = { cell: 0, aspect: 0.341, trunk: 0.534 };
const FIR_SMALL = { cell: 1, aspect: 0.42, trunk: 0.45 };
const PINE_A = { cell: 2, aspect: 0.388, trunk: 0.546 };
const PINE_B = { cell: 3, aspect: 0.468, trunk: 0.469 };
const PINE_C = { cell: 4, aspect: 0.423, trunk: 0.391 };
const OLIVE = { cell: 5, aspect: 0.931, trunk: 0.502 };
const JACARANDA = { cell: 6, aspect: 1.321, trunk: 0.526 };
const SMALL_TREE = { cell: 7, aspect: 0.676, trunk: 0.422 };
const QUIVER_TREE = { cell: 0, aspect: 0.41, trunk: 0.485 };
const YOUNG_QUIVER = { cell: 1, aspect: 0.624, trunk: 0.501 };
const BUSH = { cell: 2, aspect: 1.271, trunk: 0.328 };
const BOULDER = { cell: 3, aspect: 1.35, trunk: 0.5 };

export const THEMES: Record<TrackTheme, Theme> = {
  /** Green parkland on a bright day. */
  meadow: {
    sky: {
      photo: 'partlyCloudy', gain: 1, ambient: 1, saturation: 1,
      sunAzimuth: 34.26, worldAzimuth: 34.26, sunElevation: 47.88, sunColor: [1, 0.96, 0.87], sunIntensity: 4.6, glare: 1,
      haze: [0.425, 0.458, 0.554], fog: 0.0013, hazeTop: 0.09,
    },
    road: { tint: [1, 1, 1], wet: 0, slabs: 0, dust: [0.2, 0.17, 0.12], curbs: [[0.6, 0.59, 0.56], [0.4, 0.028, 0.022]] },
    ground: {
      photo: 'grass', colors: [[0.36, 0.56, 0.13], [0.68, 0.62, 0.28]], balance: 0, natural: 0.3, naturalTint: [0.55, 0.66, 0.35],
      trap: [0.82, 0.8, 0.78], verge: [0.5, 0.46, 0.38],
    },
    plants: {
      atlas: 'trees', density: 1, belt: 0, max: 2600, tint: [1.02, 1.06, 0.86], shadow: 0.62,
      kinds: [
        { ...FIR, height: [15, 23], weight: 5 }, { ...FIR_SMALL, height: [9, 15], weight: 4 }, { ...PINE_A, height: [14, 21], weight: 4 },
        { ...PINE_B, height: [10, 15], weight: 3 }, { ...PINE_C, height: [12, 18], weight: 3 }, { ...OLIVE, height: [6, 9], weight: 3 },
        { ...JACARANDA, height: [8, 12], weight: 4 }, { ...SMALL_TREE, height: [6, 10], weight: 3 },
      ],
    },
    horizon: 'hills', barrier: 'steel', site: 'stadium', accent: '#d6481a',
  },

  /** Mountain forest on a damp, misty morning. */
  forest: {
    sky: {
      photo: 'mist', gain: 0.5, ambient: 0.74, saturation: 1.3,
      sunAzimuth: 0, worldAzimuth: 60, sunElevation: 47, sunColor: [0.93, 0.97, 1], sunIntensity: 0.7, glare: 0,
      haze: [0.36, 0.42, 0.45], fog: 0.0029, hazeTop: 0.3,
    },
    road: { tint: [0.6, 0.62, 0.65], wet: 1, slabs: 0, dust: [0.075, 0.06, 0.035], curbs: [[0.55, 0.56, 0.55], [0.025, 0.12, 0.06]] },
    ground: {
      photo: 'moss', colors: [[0.3, 0.56, 0.12], [0.52, 0.38, 0.16]], balance: -0.04, natural: 0.45, naturalTint: [0.62, 0.8, 0.45],
      trap: [0.42, 0.42, 0.42], verge: [0.2, 0.165, 0.115],
    },
    plants: {
      atlas: 'trees', density: 2.2, belt: 0.88, max: 5000, tint: [0.74, 0.96, 0.82], shadow: 0.3,
      kinds: [
        { ...FIR, height: [20, 32], weight: 7 }, { ...FIR_SMALL, height: [10, 18], weight: 4 }, { ...PINE_A, height: [19, 28], weight: 4 },
        { ...PINE_C, height: [16, 25], weight: 2 },
      ],
    },
    horizon: 'mountains', barrier: 'steel', site: 'timber', accent: '#3f7d4e',
  },

  /** Red desert among table mountains, late in the afternoon. */
  desert: {
    sky: {
      photo: 'clear', gain: 1.75, ambient: 1.9, saturation: 1.1,
      sunAzimuth: 35.9, worldAzimuth: 132, sunElevation: 24, sunColor: [1, 0.83, 0.6], sunIntensity: 5.6, glare: 0.3,
      haze: [0.72, 0.56, 0.42], fog: 0.00085, hazeTop: 0.16,
    },
    road: { tint: [1.12, 1, 0.87], wet: 0, slabs: 0, dust: [0.42, 0.22, 0.11], curbs: [[0.62, 0.56, 0.46], [0.55, 0.17, 0.025]] },
    ground: {
      photo: 'sand', colors: [[1.5, 0.78, 0.4], [1.25, 0.86, 0.52]], balance: -0.02, natural: 0.35, naturalTint: [1.5, 1, 0.68],
      trap: [1.15, 0.78, 0.5], verge: [0.95, 0.56, 0.32],
    },
    plants: {
      atlas: 'desert', density: 1.15, belt: 0.55, max: 1600, tint: [1.12, 1, 0.82], shadow: 0.6,
      kinds: [
        { ...QUIVER_TREE, height: [4.5, 8], weight: 2 }, { ...YOUNG_QUIVER, height: [2.2, 4], weight: 2 },
        { ...BUSH, height: [0.8, 2], weight: 9 }, { ...BOULDER, height: [0.6, 2.6], weight: 4 },
      ],
    },
    horizon: 'mesas', barrier: 'concrete', site: 'desert', accent: '#e07b1f',
  },

  /** Old military airfield at sunset. */
  airfield: {
    sky: {
      photo: 'sunset', gain: 0.3, ambient: 0.4, saturation: 2.1,
      sunAzimuth: 52.5, worldAzimuth: 24, sunElevation: 12, sunColor: [1, 0.5, 0.22], sunIntensity: 4.4, glare: 0,
      haze: [0.56, 0.3, 0.19], fog: 0.0009, hazeTop: 0.045,
    },
    road: { tint: [2, 1.9, 1.75], wet: 0, slabs: 1, dust: [0.16, 0.13, 0.09], curbs: [[0.5, 0.5, 0.48], [0.5, 0.32, 0.02]] },
    ground: {
      photo: 'grass', colors: [[0.46, 0.5, 0.17], [0.78, 0.6, 0.28]], balance: 0.16, natural: 0.2, naturalTint: [0.65, 0.6, 0.35],
      trap: [0.7, 0.66, 0.62], verge: [0.42, 0.37, 0.3],
    },
    plants: {
      atlas: 'trees', density: 0.12, belt: 0, max: 900, tint: [0.72, 0.52, 0.4], shadow: 0.5,
      kinds: [{ ...OLIVE, height: [4, 7], weight: 3 }, { ...JACARANDA, height: [7, 11], weight: 4 }, { ...SMALL_TREE, height: [6, 10], weight: 4 }],
    },
    horizon: 'plain', barrier: 'blocks', site: 'airfield', accent: '#e3b11a',
  },
};

/** Unit vector towards the sun. */
export function sunDirection({ sky }: Theme): THREE.Vector3 {
  const azimuth = THREE.MathUtils.degToRad(sky.worldAzimuth);
  const elevation = THREE.MathUtils.degToRad(sky.sunElevation);
  return new THREE.Vector3(Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.sin(azimuth));
}
