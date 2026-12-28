import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

/** Surface textures; colour maps are sRGB, the rest is linear data. */
export interface Assets {
  /** Half-dome sky photo, encoded as sqrt(radiance / SKY_RANGE). */
  sky: THREE.Texture;
  /** Equirectangular HDR used for reflections and ambient light. */
  skyLight: THREE.DataTexture;
  asphaltColor: THREE.Texture;
  asphaltNormal: THREE.Texture;
  asphaltRough: THREE.Texture;
  grassColor: THREE.Texture;
  grassNormal: THREE.Texture;
  gravelColor: THREE.Texture;
  gravelNormal: THREE.Texture;
  concreteColor: THREE.Texture;
  concreteNormal: THREE.Texture;
  treesColor: THREE.Texture;
  treesAlpha: THREE.Texture;
}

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
  const texture = async (name: string, kind: 'color' | 'data', repeat = true) => {
    const tex = await track(loader.loadAsync(`${base}${name}.webp`));
    tex.colorSpace = kind === 'color' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 12;
    return tex;
  };

  const [
    sky, skyLight, asphaltColor, asphaltNormal, asphaltRough, grassColor, grassNormal,
    gravelColor, gravelNormal, concreteColor, concreteNormal, treesColor, treesAlpha,
  ] = await Promise.all([
    texture('sky', 'data', false),
    track(new HDRLoader().setDataType(THREE.FloatType).loadAsync(`${base}sky_light.hdr`)),
    texture('asphalt_color', 'color'),
    texture('asphalt_normal', 'data'),
    texture('asphalt_rough', 'data'),
    texture('grass_color', 'color'),
    texture('grass_normal', 'data'),
    texture('gravel_color', 'color'),
    texture('gravel_normal', 'data'),
    texture('concrete_color', 'color'),
    texture('concrete_normal', 'data'),
    texture('trees_color', 'color', false),
    texture('trees_alpha', 'data', false),
  ]);

  return {
    sky, skyLight, asphaltColor, asphaltNormal, asphaltRough, grassColor, grassNormal,
    gravelColor, gravelNormal, concreteColor, concreteNormal, treesColor, treesAlpha,
  };
}
