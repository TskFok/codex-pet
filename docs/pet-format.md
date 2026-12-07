# 桌宠 3D 模型包格式（VRM 1.0 / 0.x）

应用已全面升级为基于 **VRM + 共享 `.vrma` 动作库 + Three.js WebGL2** 的纯 3D 桌宠渲染架构。每个宠物包由 UTF-8 编码的 `pet.json`（第 2 版清单）与主 `.vrm` 角色模型（及可选的 `.vrma` 覆盖动画）组成。

## 第 2 版清单（`pet.json`）

```json
{
  "version": 2,
  "id": "my-vrm-pet",
  "name": "我的桌宠",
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
- `expressionMap` 将应用内情绪映射到模型自身的 VRM 表情预设或自定义表情名。
- `expressionPoses`：可选表情联动姿态表（目前支持 `belly-laugh` 捧腹大笑），在自由站立或轻反应动作下触发对应情绪时叠加可逆程序化身体姿态，不干扰工位、坐姿、边缘躲藏或拖拽姿态。
- `animationOverrides`：可选动作覆盖映射，键为共享动作名（如 `idle`、`sit-idle`、`work-typing`、`drag-dangle` 等），值为包内相对 `.vrma` 路径（单文件最大 `4 MiB`，须包含 `VRMC_vrm_animation` 扩展）。
- `armClearance.useMeshEnvelope`：可选布尔值。开启后，运行时从蒙皮网格采样前臂外缘，并随动画更新躯干碰撞包络。`sections` 的首末高度限定躯干采样范围，`margin` 指定安全余量。

### 可选头盔特效（`helmetFx`）

```json
{
  "eyeMaterialNames": ["HelmetEyeGlow"],
  "neutral": { "color": "#A21C21", "intensity": 0.95, "pulseHz": 0.65, "pulseAmplitude": 0.12 },
  "expressions": {
    "angry": { "color": "#FF3023", "intensity": 3.1, "pulseHz": 6.8, "pulseAmplitude": 0.61, "flicker": 0.12 }
  },
  "angrySteam": {
    "anchorName": "helmet_vent_anchor",
    "localOffset": [0, -0.014, 0.171],
    "holeOffsets": [-0.02, -0.007, 0.007, 0.02],
    "triggerExpressions": ["angry"],
    "particlesPerSecond": 76,
    "speed": 0.68,
    "spread": 0.17,
    "color": "#EEF4F6"
  }
}
```

- `eyeMaterialNames` 按完整名称匹配 VRM 场景中的 1–16 个材质。优先调节自发光通道，也支持只有基础颜色的材质。建议用独立的镜片材质。
- `neutral` 定义待机发光。可选的 `expressions` 为不同情绪覆盖发光参数。未配置的情绪使用待机参数。可用情绪为 `happy`、`excited`、`confused`、`angry`、`shy`、`sleepy`、`surprised`、`dizzy`、`smug`、`wink`。
- 发光 `color` 为 `#RRGGBB` sRGB 色值。`intensity` 为基准亮度，范围为 0–16。`pulseHz` 为每秒脉动次数，范围为 0–30。`pulseAmplitude` 和可选的 `flicker` 分别控制周期波动和不规则闪动，范围为 0–1，`flicker` 默认是 0。
- 可选的 `angrySteam` 从 `anchorName` 指定的节点发射。锚点应随头部骨骼运动，局部 +Y 指向喷射方向。找不到锚点时，发射点使用归一化头骨局部 `localOffset`，沿 +Z 略向下喷射。`localOffset` 的三个分量各在 −3 到 3 之间。`holeOffsets` 提供 1–16 个局部 X 轴偏移，每个在 −0.5 到 0.5 之间。偏移均使用模型归一化前的单位。
- `triggerExpressions` 列出触发喷射的情绪。`particlesPerSecond` 是满表情权重时所有气孔合计的发射速率，范围为 0–120。`speed` 为初速，使用模型归一化前的单位每秒，范围为 0–5。`spread` 为发散系数，范围为 0–1。`color` 为 `#RRGGBB` 蒸汽色值。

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
- **旧配置平滑迁移**：历史 `preferences.json` 中指向已退役内置宠物（`yueying-cape-dancer`、`deepseek-whale-maid`、`deepseek-whale-maid-3d`、`chibi-starter-vrm`）的配置会在加载时自动回退至默认 3D 宠物 `chatgpt-dragon-3d`。
