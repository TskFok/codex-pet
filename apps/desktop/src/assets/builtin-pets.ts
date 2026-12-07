import dragonModelUrl from '../../../../pet-output/chatgpt-dragon-3d/package/model.vrm?url';
import neroModelUrl from '../../../../pet-output/nero-padoru-3d/package/model.vrm?url';
import darkAngelModelUrl from '../../../../pet-output/dark-angel-3d/package/model.vrm?url';
import deepModelUrl from '../../../../pet-output/deep-3d/package/model.vrm?url';
import mioModelUrl from '../../../../pet-output/mio-3d/package/model.vrm?url';
import mioWavingUrl from '../../../../pet-output/mio-3d/package/animations/waving.vrma?url';
import type { PetAsset, PetManifest } from '../types';
import dragonManifest from './chatgpt-dragon-3d.json';
import neroManifest from './nero-padoru-3d.json';
import darkAngelManifest from './dark-angel-3d.json';
import deepManifest from './deep-3d.json';
import mioManifest from './mio-3d.json';

function builtinAsset(
  manifest: Omit<PetManifest, 'version'> & { version: number },
  modelUrl: string,
  animationOverrideUrls?: Record<string, string>,
): PetAsset {
  if (manifest.version !== 2) throw new Error(`不支持此内置 3D 桌宠清单版本：${manifest.id}`);
  return animationOverrideUrls
    ? { manifest: { ...manifest, version: 2 }, modelUrl, animationOverrideUrls }
    : { manifest: { ...manifest, version: 2 }, modelUrl };
}

export const defaultPet = builtinAsset(dragonManifest, dragonModelUrl);
const neroPet = builtinAsset(neroManifest, neroModelUrl);
const darkAngelPet = builtinAsset(
  darkAngelManifest as unknown as Omit<PetManifest, 'version'> & { version: number },
  darkAngelModelUrl,
);
const deepPet = builtinAsset(deepManifest, deepModelUrl);
const mioPet = builtinAsset(mioManifest, mioModelUrl, { waving: mioWavingUrl });

export const builtinPets: ReadonlyMap<string, PetAsset> = new Map([
  [defaultPet.manifest.id, defaultPet],
  [neroPet.manifest.id, neroPet],
  [darkAngelPet.manifest.id, darkAngelPet],
  [deepPet.manifest.id, deepPet],
  [mioPet.manifest.id, mioPet],
]);
