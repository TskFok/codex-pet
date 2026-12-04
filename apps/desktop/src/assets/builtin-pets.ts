import whaleMaidModelUrl from '../../../../pet-output/deepseek-whale-maid-3d/package/model.vrm?url';
import dragonModelUrl from '../../../../pet-output/chatgpt-dragon-3d/package/model.vrm?url';
import neroModelUrl from '../../../../pet-output/nero-padoru-3d/package/model.vrm?url';
import darkAngelModelUrl from '../../../../pet-output/dark-angel-3d/package/model.vrm?url';
import type { PetAsset, PetManifest, PoseCorrectiveConfig } from '../types';
import whaleMaidManifest from './deepseek-whale-maid-3d.json';
import whaleMaidCorrectives from './deepseek-whale-maid-3d-correctives.json';
import dragonManifest from './chatgpt-dragon-3d.json';
import neroManifest from './nero-padoru-3d.json';
import darkAngelManifest from './dark-angel-3d.json';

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
const dragonPet = builtinAsset(dragonManifest, dragonModelUrl);
const neroPet = builtinAsset(neroManifest, neroModelUrl);
const darkAngelPet = builtinAsset(
  darkAngelManifest as unknown as Omit<PetManifest, 'version'> & { version: number },
  darkAngelModelUrl,
);

export const builtinPets: ReadonlyMap<string, PetAsset> = new Map([
  [defaultPet.manifest.id, defaultPet],
  [dragonPet.manifest.id, dragonPet],
  [neroPet.manifest.id, neroPet],
  [darkAngelPet.manifest.id, darkAngelPet],
]);
