import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import type { SkyName } from './themes';

/** Colour maps are sRGB, the rest is linear data. */
const TEXTURES = {
  asphaltColor: 'asphalt_color', asphaltNormal: 'asphalt_normal', asphaltRough: 'asphalt_rough',
  grassColor: 'grass_color', grassNormal: 'grass_normal',
  mossColor: 'moss_color', mossNormal: 'moss_normal',
  sandColor: 'sand_color', sandNormal: 'sand_normal',
  gravelColor: 'gravel_color', gravelNormal: 'gravel_normal',
  concreteColor: 'concrete_color', concreteNormal: 'concrete_normal',
  woodColor: 'wood_color', woodNormal: 'wood_normal',
  ironColor: 'iron_color', ironNormal: 'iron_normal',
  rockColor: 'rock_color', rockNormal: 'rock_normal',
  treesColor: 'trees_color', treesAlpha: 'trees_alpha',
  desertColor: 'desert_color', desertAlpha: 'desert_alpha',
} as const;

const SKIES: Record<SkyName, string> = { partlyCloudy: 'sky', mist: 'sky_mist', clear: 'sky_clear', sunset: 'sky_sunset' };

export interface Sky {
  /** Upper half of the sky, encoded as sqrt(radiance / SKY_RANGE). */
  dome: THREE.Texture;
  /** Equirectangular HDR used for reflections and ambient light. */
  light: THREE.DataTexture;
}

export type Assets = Record<keyof typeof TEXTURES, THREE.Texture> & { skies: Record<SkyName, Sky> };

export async function loadAssets(onProgress: (fraction: number) => void): Promise<Assets> {
  const base = `${import.meta.env.BASE_URL}assets/`;
  const loader = new THREE.TextureLoader();
  let done = 0;
  let total = 0;
  const track = <T>(p: Promise<T>): Promise<T> => {
    total++;
    return p.then((v) => {
      onProgress(++done / total);
      return v;
    });
  };
  const all = async <K extends string, V, R>(entries: Record<K, V>, load: (value: V) => Promise<R>) =>
    Object.fromEntries(await Promise.all(Object.entries<V>(entries).map(async ([k, v]) => [k, await load(v)]))) as Record<K, R>;

  const texture = async (file: string) => {
    const tex = await track(loader.loadAsync(`${base}${file}.webp`));
    if (file.endsWith('_color')) tex.colorSpace = THREE.SRGBColorSpace;
    const atlas = file.startsWith('trees') || file.startsWith('desert');
    if (!atlas) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 12;
    return tex;
  };
  const sky = async (file: string): Promise<Sky> => {
    const [dome, light] = await Promise.all([
      track(loader.loadAsync(`${base}${file}.webp`)),
      track(new HDRLoader().setDataType(THREE.FloatType).loadAsync(`${base}${file}_light.hdr`)),
    ]);
    dome.wrapS = THREE.RepeatWrapping;
    dome.generateMipmaps = false;
    dome.minFilter = THREE.LinearFilter;
    return { dome, light };
  };

  const [textures, skies] = await Promise.all([all(TEXTURES, texture), all(SKIES, sky)]);
  return { ...textures, skies };
}
