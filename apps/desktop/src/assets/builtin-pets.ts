import whaleMaidModelUrl from '../../../../pet-output/deepseek-whale-maid-3d/package/model.vrm?url';
import starterModelUrl from '../../../../pet-output/chibi-starter-vrm/package/model.vrm?url';
import dragonModelUrl from '../../../../pet-output/chatgpt-dragon-3d/package/model.vrm?url';
import type { PetAsset, PetManifest, PoseCorrectiveConfig } from '../types';
import whaleMaidManifest from './deepseek-whale-maid-3d.json';
import whaleMaidCorrectives from './deepseek-whale-maid-3d-correctives.json';
import starterManifest from './chibi-starter-vrm.json';
import dragonManifest from './chatgpt-dragon-3d.json';

function builtinAsset(
  manifest: Omit<PetManifest, 'version'> & { version: number },
  modelUrl: string,
  poseCorrectives?: PoseCorrectiveConfig,
): PetAsset {
  if (manifest.version !== 2) throw new Error(`不支持此内置 3D 桌宠清单版本：${manifest.id}`);
  return { manifest: { ...manifest, version: 2 }, modelUrl, poseCorrectives };
}

export const defaultPet = builtinAsset(
  whaleMaidManifest,
  whaleMaidModelUrl,
  whaleMaidCorrectives as PoseCorrectiveConfig,
);
const starterPet = builtinAsset(starterManifest, starterModelUrl);
const dragonPet = builtinAsset(dragonManifest, dragonModelUrl);

export const builtinPets: ReadonlyMap<string, PetAsset> = new Map([
  [defaultPet.manifest.id, defaultPet],
  [starterPet.manifest.id, starterPet],
  [dragonPet.manifest.id, dragonPet],
]);
