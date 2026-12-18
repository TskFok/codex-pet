# Claude Code 桌宠 Hook 接入

本适配器为 Claude Code（CLI、IDE 扩展与 Claude 桌面端的 Code）提供分级生命周期提醒。Hook 写入用户级 `settings.json`，默认路径为 `~/.claude/settings.json`，设置 `CLAUDE_CONFIG_DIR` 时改用该目录。能力边界见 [compatibility.json](compatibility.json)。

| 能力 | 当前实现与状态 |
| --- | --- |
| 回合开始 | `UserPromptSubmit` 上报开始，回合 ID 取 `prompt_id` |
| 正常结束 | `Stop` 判完成；`background_tasks` 中仍有运行中任务时只重申开始，等宿主唤醒后再次 `Stop` |
| 失败 | `StopFailure` 判失败；`rate_limit`、`billing_error` 只显示固定提示「额度已达上限」 |
| 中断 | `Interrupt` 判中断 |
| 权限确认 / 提问 | `Notification` 的 `permission_prompt` 判待审批，`elicitation_dialog`、`elicitation_url_dialog` 判待回答 |
| 待处理解除 | 随后的 `PostToolUse`、`PostToolUseFailure`、`PermissionDenied` 或 `ElicitationResult` 解除；回合结束也会清除 |
| 子代理 | 带 `agent_id` 的开始 / 结束属于父回合，不单独上报 |
| 项目识别 | 只展示 `cwd` 末级目录名 |
| 原会话跳转 | 不支持精确跳转，降级为「打开应用」（Claude 桌面端）和「复制会话 ID」，可用 `claude --resume <ID>` 恢复 |

## 身份、顺序与隐私

- `session_id` 是会话 ID，观察范围为 `hook-session:<session_id>`；安装 ID 由安装计划生成 UUID，写入命令并在升级时保留。
- 序号为 `发生毫秒 × 4 + 阶段`（开始 0、待处理 1、解除 2、结束 3）。同回合迟到的开始不会重开已结束的回合，新 `prompt_id` 的开始会开启新回合。
- 待处理提示只在本机桌宠数据目录的 `claude-code/` 下记录一个不透明请求 ID，目录仅当前用户可访问。没有待处理提示时，工具事件只检查该文件后直接退出，不投递事件。
- 不保存提示词、消息正文、工具参数、错误原文、transcript 或完整本机路径。
- 每个 Hook 超时 1 秒，先写待发送区，再在 200 ms 内尝试本机投递。成功和失败都不向 stdout 输出内容，因为 `UserPromptSubmit` 的 stdout 会被注入上下文。也不订阅 `PreToolUse` / `PermissionRequest`，不会影响宿主权限决策。

## 已知限制

- 以上逻辑由合成 fixture 和临时目录测试覆盖，尚未在真实 Claude Code 会话中做端到端验证。Windows 上 Claude Code 通过 Git Bash 执行命令，单引号路径形式未在真机验证。
- 权限确认后，待处理状态要等该工具执行完毕（`PostToolUse`）才解除，长时间运行的命令期间仍显示待处理。
- `background_tasks` 判定依赖条目上的 `status` 字段；缺少该字段时按仍在运行处理。
- 宿主没有对应 Hook 的异常退出不会产生结束提醒，下一次提问会开启新回合。

## 生成并显式应用安装计划

桌宠设置的 Claude Code 页可一键安装或撤销。也可以手动操作：

```sh
cargo build -p pet-bridge
PET_TEST_ROOT="$(mktemp -d)"
PET_BRIDGE="$PWD/target/debug/pet-bridge"
"$PET_BRIDGE" claude-code-hooks plan-install \
  --config "$PET_TEST_ROOT/settings.json" \
  --bridge "$PET_BRIDGE" \
  --plan "$PET_TEST_ROOT/install-plan.json"
```

stdout 是合并后的完整设置，供审阅。审阅后显式应用：

```sh
"$PET_BRIDGE" claude-code-hooks apply \
  --config "$PET_TEST_ROOT/settings.json" \
  --plan "$PET_TEST_ROOT/install-plan.json"
```

只增删自有匹配组（命令形如 `'<pet-bridge 路径>' claude-code --installation-id <UUID>`），完整保留 `settings.json` 的其他键和第三方 Hook。重复安装不会重复添加，路径升级保留安装 ID。自有条目被手动修改时报冲突，不会覆盖。应用前后各核对一次内容哈希，并生成 `.settings.json.pet-bridge.<UUID>.backup.json` 与 `.manifest.json`。

## 脱敏探测

```sh
printf '%s' '{"hook_event_name":"UserPromptSubmit","session_id":"test-session","prompt_id":"test-prompt","cwd":"/workspace/codex-pet","prompt":"仅测试"}' |
  "$PET_BRIDGE" claude-code --probe-dir "$PET_TEST_ROOT/events"
```

## 按清单撤销

```sh
"$PET_BRIDGE" claude-code-hooks plan-remove \
  --config "$PET_TEST_ROOT/settings.json" \
  --manifest "$PET_TEST_ROOT/install-plan.json" \
  --plan "$PET_TEST_ROOT/remove-plan.json"
"$PET_BRIDGE" claude-code-hooks apply \
  --config "$PET_TEST_ROOT/settings.json" \
  --plan "$PET_TEST_ROOT/remove-plan.json"
```

只删除内容哈希仍与安装清单一致的自有条目，清空的事件数组一并移除；第三方 Hook 和用户改过的条目都会保留。
