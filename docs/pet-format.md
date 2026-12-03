# 桌宠 3D 模型包格式（VRM 1.0 / 0.x）

应用已全面升级为基于 **VRM + 共享 `.vrma` 动作库 + Three.js WebGL2** 的纯 3D 桌宠渲染架构。每个宠物包由 UTF-8 编码的 `pet.json`（第 2 版清单）与主 `.vrm` 角色模型（及可选的 `.vrma` 覆盖动画）组成。

## 第 2 版清单（`pet.json`）

```json
{
  "version": 2,
  "id": "deepseek-whale-maid-3d",
  "name": "DeepSeek娘",
  "model": {
    "path": "model.vrm",
    "scale": 1.0,
    "yOffset": 0.0,
    "cameraFov": 26,
    "cameraDistance": 2.45,
    "cameraTargetY": 0.52
  },
  "expressionMap": {
    "happy": "happy",
    "excited": "happy",
    "confused": "neutral",
    "angry": "angry",
    "shy": "relaxed",
    "sleepy": "relaxed",
    "surprised": "surprised",
    "dizzy": "sad"
  },
  "animationOverrides": {
    "sit-idle": "animations/custom-sit.vrma"
  }
}
```

### 字段说明

- `version`：固定为 `2`。
- `id`：跨平台文件名可用的单段标识；`name`：非空显示名称。
- `model.path`：包内相对路径，扩展名必须为 `.vrm`（支持 VRM 1.0 `VRMC_vrm` 与 VRM 0.x `VRM` GLB 容器），单文件最大 `32 MiB`。绝对路径、`.`、`..`、反斜杠、Windows 设备名、符号链接和重解析点都会被拒绝。
- `model.scale`、`yOffset`、`cameraFov`、`cameraDistance`、`cameraTargetY`：可选校准参数；前端加载器会自动将任意比例的 VRM 脚底归一化至 `y = 0`、高度归一化至 `1.0 * scale`，确保坐姿与 3D 工位办公椅/书桌精准对齐。
- `expressionMap`：可选情绪映射表，将应用内 8 种情绪（`happy`、`excited`、`confused`、`angry`、`shy`、`sleepy`、`surprised`、`dizzy`）映射到模型自身的 VRM 表情预设或自定义表情名。
- `expressionPoses`：可选表情联动姿态表（目前支持 `belly-laugh` 捧腹大笑），在自由站立或轻反应动作下触发对应情绪时叠加可逆程序化身体姿态，不干扰工位、坐姿、边缘躲藏或拖拽姿态。
- `animationOverrides`：可选动作覆盖映射，键为共享动作名（如 `idle`、`sit-idle`、`work-typing`、`drag-dangle` 等），值为包内相对 `.vrma` 路径（单文件最大 `4 MiB`，须包含 `VRMC_vrm_animation` 扩展）。
- `armClearance.useMeshEnvelope`：可选布尔值。开启后，运行时从蒙皮网格采样前臂外缘，并随动画更新躯干碰撞包络。`sections` 的首末高度限定躯干采样范围，`margin` 指定安全余量。

## 共享 `.vrma` 动作库

应用内置 22 个标准 `VRMC_vrm_animation` v1.0 共享动作（位于 `apps/desktop/src/assets/animations/`），所有 VRM 角色自动复用，无需逐模型重制动画：

- **基础与任务**：`idle`、`running-right`、`running-left`、`running`、`waving`、`jumping`、`waiting`、`review`、`failed`、`stretch`
- **坐姿与休息**：`sit-enter`、`sit-idle`（坐姿晃脚）、`sit-doze`（坐姿打盹）、`sit-exit`、`sleep-curl`（蜷缩打盹）
- **全 3D 工位办公**：`work-typing`、`work-sprint`、`work-think`、`work-confirm`
- **桌宠交互**：`drag-dangle`（被拎悬空扑腾挣扎）、`edge-peek-left`、`edge-peek-right`

可通过 `node scripts/desktop-pet/generate-vrma.mjs` 重新生成基础 `.vrma` 动作，或在 Blender 中导入并艺术精修后直接覆盖替换。

## 导入与协议加载

- **一键单文件导入**：`pet_core::pet_package::import_pet_to_library_with_reserved` 同时支持导入完整目录包或单个 `.vrm` 文件；导入单文件时会自动校验 GLB/VRM 头、提取模型元信息名称并生成默认 `pet.json`，原子发布到 `AppPaths::pets/<id>/`。
- **零 Base64 二进制流加载**：桌面端注册了 Tauri 自定义协议 `pet-asset://`（Windows 为 `http://pet-asset.localhost`），按 `pet_core::pet_package::load_pet_file` 校验安全路径后直接返回 `model/gltf-binary` 原始字节流。
- **旧配置平滑迁移**：历史 `preferences.json` 中指向已退役内置宠物（`yueying-cape-dancer`、`deepseek-whale-maid`、`chibi-starter-vrm`）的配置会在加载时自动回退至默认 3D 宠物 `deepseek-whale-maid-3d`。
