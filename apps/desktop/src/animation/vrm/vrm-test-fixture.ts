import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';
import { SHARED_VRMA_CLIPS, VRM_CLIP_IDS } from '../../assets/animations';
import { MIO_PROP_IDS, MIO_PROP_URLS } from '../../assets/props';

const modelPackages = new URL('../../../../../pet-output/', import.meta.url);
const animations = new URL('../../assets/animations/', import.meta.url);
const props = new URL('../../assets/props/', import.meta.url);

function withoutTextures(bytes: Buffer): Buffer {
  const binOffset = 20 + bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString('utf8', 20, binOffset));
  // 只剥离 Node 无法解码的图片引用，保留骨骼、网格、形态键和碰撞体。
  for (const material of gltf.materials ?? []) {
    delete material.normalTexture;
    delete material.occlusionTexture;
    delete material.emissiveTexture;
    delete material.pbrMetallicRoughness?.baseColorTexture;
    delete material.pbrMetallicRoughness?.metallicRoughnessTexture;
    delete material.extensions?.VRMC_materials_mtoon;
  }
  for (const material of gltf.extensions?.VRM?.materialProperties ?? []) {
    material.textureProperties = {};
  }
  delete gltf.textures;
  delete gltf.images;
  const json = Buffer.from(JSON.stringify(gltf));
  const paddedLength = Math.ceil(json.length / 4) * 4;
  const result = Buffer.alloc(20 + paddedLength + bytes.length - binOffset);
  bytes.copy(result, 0, 0, 20);
  result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(paddedLength, 12);
  result.fill(0x20, 20, 20 + paddedLength);
  json.copy(result, 20);
  bytes.copy(result, 20 + paddedLength, binOffset);
  return result;
}

export function mockVrmAssetFetch(baseline?: string): void {
  const urls = new Map(VRM_CLIP_IDS.map((id) => [SHARED_VRMA_CLIPS[id].url, id]));
  const propUrls = new Map(MIO_PROP_IDS.map((id) => [MIO_PROP_URLS[id], id]));
  vi.stubGlobal('fetch', async (url: string) => {
    let bytes: Buffer;
    if (url.startsWith('model:')) {
      bytes = withoutTextures(
        await readFile(new URL(`${url.slice(6)}/package/model.vrm`, modelPackages)),
      );
    } else if (baseline && url.startsWith('baseline:')) {
      bytes = await readFile(join(baseline, `${url.slice(9)}.vrma`));
    } else if (propUrls.has(url)) {
      bytes = withoutTextures(await readFile(new URL(`${propUrls.get(url)}.glb`, props)));
    } else {
      const id = urls.get(url);
      if (!id) throw new Error(`未知测试资源：${url}`);
      bytes = await readFile(new URL(`${id}.vrma`, animations));
    }
    return { ok: true, arrayBuffer: async () => Uint8Array.from(bytes).buffer };
  });
}
