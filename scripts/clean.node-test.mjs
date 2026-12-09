import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CLEAN_TARGETS, cleanWorkspace } from "./clean.mjs";

async function exists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

describe("cleanWorkspace", () => {
  it("清理构建产物与 Vite 缓存，同时保留依赖与源码文件", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "codex-pet-clean-"));
    try {
      for (const relativePath of CLEAN_TARGETS) {
        const dirPath = path.join(tempRoot, relativePath);
        await mkdir(dirPath, { recursive: true });
        await writeFile(path.join(dirPath, "artifact.tmp"), "generated", "utf8");
      }

      const preservedFiles = [
        "node_modules/.modules.yaml",
        "apps/desktop/node_modules/vite/package.json",
        "apps/desktop/src-tauri/permissions/custom.toml",
        "pet-output/default/package/model.vrm",
        "diagnostics/session.log",
      ];
      for (const relativePath of preservedFiles) {
        const filePath = path.join(tempRoot, relativePath);
        await mkdir(path.dirname(filePath), { recursive: true });
        await writeFile(filePath, "keep", "utf8");
      }

      await cleanWorkspace({ repoRoot: tempRoot });

      for (const relativePath of CLEAN_TARGETS) {
        assert.equal(
          await exists(path.join(tempRoot, relativePath)),
          false,
          `应已删除 ${relativePath}`,
        );
      }

      for (const relativePath of preservedFiles) {
        assert.equal(
          await exists(path.join(tempRoot, relativePath)),
          true,
          `应保留 ${relativePath}`,
        );
      }

      // 重复执行在目录已不存在时仍应成功
      await cleanWorkspace({ repoRoot: tempRoot });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
