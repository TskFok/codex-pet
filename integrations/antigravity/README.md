# Antigravity 桌宠 Hook 接入

本适配器按分级范围支持 Antigravity（Antigravity 2.0 桌面端、Antigravity IDE 与 `agy` CLI）的生命周期提醒。当前订阅 `PreInvocation` 与 `Stop`，不挂载会干预权限决策的 `PreToolUse`；**不支持精确审批/提问待处理同步**，原会话导航采用「打开应用 + 复制会话 ID」降级策略。能力边界见 [compatibility.json](compatibility.json)。

| 能力 | 当前实现与状态 |
| --- | --- |
| 回合开始 | `PreInvocation` 在 `invocationNum <= 1` 或省略时上报开始，跳过同回合中间调用 |
| 正常停止 | `NO_TOOL_CALL`、`MODEL_STOP` 先检查后台任务和消息，再由桌面端确认 |
| 失败、中断与未知结束 | 非空 `error` 优先判失败。`ERROR`、额度和令牌预算耗尽也判失败。`USER_CANCELED` 判中断。`MAX_INVOCATIONS`、`MAX_FORCED_INVOCATIONS` 等其余原因判未知。这三类终态均不等待空闲确认 |
| 项目工作区识别 | 只展示工作区末级目录名 |
| 精确审批 / 提问等待与解除 | 当前适配器不支持，默认不订阅 `PreToolUse` / `PostToolUse` |
| 原会话跳转 | 默认降级为「打开应用」和「复制会话 ID」（`conversationId`） |

## 怎样确认任务完成

1. **Hook 先检查后台工作。** 正常停止时，若 `fullyIdle: false`，或会话 `.system_generated/messages/undelivered/` 中有除 `read.json` 外的常规 `.json` 文件，仍上报 `TurnStarted`。后台命令、定时器和子代理可长时间静默。桌宠不会根据空闲时长推断结束。缺失或为 `null` 的 `fullyIdle` 兼容旧载荷，其他非布尔值无效。
2. **桌面端等待其他 Stop Hook。** 正常结束候选和步骤水位先写入本地日志，随即返回 ACK，重复事件按 `eventId` 去重。桌面端每 500 ms 检查一次，宽限期为 600 ms。
   - **乱序投递。** 更高序号的开始或结束事件、同回合发生时间不早于 Stop 的开始事件，以及同回合的失败、中断或未知结束，都会撤销候选。旧回合的低序号事件和同回合迟到的早期 `PreInvocation` 不会撤销候选。缺少可比序号时，其他回合的开始或结束仍会撤销候选。
   - **离线补发。** 已过宽限期的 Stop 可在首次检查时确认。`transcript.jsonl` 在 Stop 后 600 ms 内刷盘的同回合步骤仍计入基线。若文件修改时间超过该窗口，则从 Stop 的回合锚点检查后续进度。发现新步骤或更新的回合锚点时撤销候选。
3. **父会话等待唤醒。** 有未投递消息时继续暂缓。同一安装下，沿 `parentSessionId` 可追溯到父会话的任意后代处于 `running` 或 `needs_attention` 时，也继续暂缓。观察到后代全部退出活跃状态后，另留 1.5 秒供父会话唤醒。没有新步骤、消息或其他阻塞条件时才释放原来的结束。
4. **补偿漏收的 Hook。** 桌面端检查运行中和近 7 天的 `unknown` 会话，包括重启后降级的会话。日志中明确的执行器错误或额度错误会等待 4 秒让真实 Hook 优先到达。`stophooks.go` 的 `codex-pet_Stop` 信号及 `provider.go` 等位置报告的同名 Hook 失败可校准为未知结束，仍检查后代、消息和步骤推进。日志缺少会话 ID，多会话关联依赖本地数据库文件修改时间等线索。仅凭 `SYSTEM / ERROR_MESSAGE` 不会判失败，宿主可能自动重试。
5. **续跑与提醒。** 运行中和近 7 天的 `unknown` 会话发现更高回合锚点时，可补发漏收的开始事件。近 7 天内已完成、失败或中断的会话还须满足两个条件，`transcript.jsonl` 在最近 15 秒内修改，且修改时间不早于会话最后一次事件。这样可避免将已结束的历史回合误判为仍在运行。新回合清除上一轮的失败摘要。运行时隐藏同会话已知旧回合的未读结束气泡和挥手动画，历史通知仍保持未读。

## 身份、隐私与契约边界

- `conversationId` 对应 `sessionId`。优先从 transcript 末尾 64 KiB 查找最近的 `USER_INPUT`、`USER_EXPLICIT` 或系统 `SYSTEM_MESSAGE`，未命中再向前补读，总量最多 4 MiB。以该步的 `step_index` 生成 `step-<N>`，开始序号为 `N × 16`，Hook 结束加上 `1 + min(executionNum, 14)`，日志校准结束加 15。缺少锚点时开始事件不带回合 ID 和序号，结束仅可退回 `execution-<N>`，此时跨回合区分能力受限。
- 消息和 transcript 仅在本机读取。事件、日志和摘要不保存提示词、消息正文、transcript 正文、错误原文或完整本机路径。额度特征只转换成固定提示「额度已达上限」。
- Hook 超时为 1 秒，先写待发送区，再在 200 ms 内尝试本机投递。`PreInvocation` / `SessionStart` 输出 `{}`，`Stop` 输出 `{"decision":"allow"}`。桌面端的确认等待不阻塞宿主循环。
- 以上逻辑通过合成 fixture、临时目录和本地日志重放测试。尚未在桌面端、IDE 和 CLI 真机上全量验证多 Hook 顺序、后台唤醒与子代理时序。桌面端只能检查可发现的宿主目录和已上报的父子关系，确认窗口结束后才出现的续跑信号可能晚于提醒。

## 生成并显式应用安装计划

默认写入 Antigravity 全局配置 `~/.gemini/config/hooks.json`（可通过 `ANTIGRAVITY_CONFIG_HOME` 覆盖根目录）下的独立命名键 `"codex-pet"`，保留同一文件中的其他命名 Hook；也可将 `--config` 指向插件目录或工作区 `.agents/hooks.json`。

```sh
cargo build -p pet-bridge
PET_TEST_ROOT="$(mktemp -d)"
PET_BRIDGE="$PWD/target/debug/pet-bridge"
"$PET_BRIDGE" antigravity-hooks plan-install \
  --config "$PET_TEST_ROOT/hooks.json" \
  --bridge "$PET_BRIDGE" \
  --plan "$PET_TEST_ROOT/install-plan.json"
```

审阅输出后显式应用：

```sh
"$PET_BRIDGE" antigravity-hooks apply \
  --config "$PET_TEST_ROOT/hooks.json" \
  --plan "$PET_TEST_ROOT/install-plan.json"
```

## 脱敏探测

```sh
printf '%s' '{"conversationId":"ec33ebf9-0cba-4100-8142-c61503f6c587","executionNum":1,"terminationReason":"NO_TOOL_CALL","fullyIdle":true,"workspacePaths":["/workspace/codex-pet"]}' |
  "$PET_BRIDGE" antigravity --event stop --probe-dir "$PET_TEST_ROOT/events"
```

## 按清单撤销

```sh
"$PET_BRIDGE" antigravity-hooks plan-remove \
  --config "$PET_TEST_ROOT/hooks.json" \
  --manifest "$PET_TEST_ROOT/install-plan.json" \
  --plan "$PET_TEST_ROOT/remove-plan.json"
"$PET_BRIDGE" antigravity-hooks apply \
  --config "$PET_TEST_ROOT/hooks.json" \
  --plan "$PET_TEST_ROOT/remove-plan.json"
```

仅删除内容哈希仍与安装清单一致的 `"codex-pet"` 条目，完整保留第三方 Hook 及用户手动修改后的配置。
