# Codex Pet

macOS / Windows 独立 3D 桌宠。它接收 Codex、Claude Code、Antigravity 与 DeepSeek Harness 的任务提醒，点击气泡即可打开对应会话或来源应用。

桌宠只负责提醒与跳转，不会代你回答、批准或控制任务。

## 安装

从 [Releases](https://github.com/TskFok/codex-pet/releases) 下载对应平台的安装包，可用同页的 `SHA256SUMS.txt` 校验：

| 平台 | 安装包 | 系统要求 |
| --- | --- | --- |
| macOS（Apple Silicon） | `.dmg` | macOS 13 或更高版本 |
| Windows（x64） | `.exe` | Windows 10 22H2 / Windows 11，缺少 WebView2 时安装程序会联网下载 |

安装包未签名，首次打开时系统可能拦截，请确认来源后在系统提示或安全设置中放行。应用不会自动更新，升级时请重新下载安装。

macOS Intel 没有现成安装包，需要[从源码构建](CONTRIBUTING.md)。

## 快速开始

1. 启动 Codex Pet，桌宠出现在桌面上，同时系统托盘（macOS 菜单栏）显示图标。
2. 从托盘菜单打开「设置」，切换到要接入的来源。
3. Codex、Claude Code、Antigravity 点击「安装或更新 Hooks」；DeepSeek Harness 点击「生成安装包」，再到 Harness 插件页安装。
4. Codex 还需要在它自己的界面中审阅并信任新增的 Hooks（CLI 使用 `/hooks`）。
5. 在来源中发起一次任务，桌宠会随任务状态变化并弹出提醒。

安装 Hooks 前会备份原配置，且只增删桌宠自己的条目。需要撤销时，在同一页面点击「撤销自有 Hooks」，Harness 点击「查看撤销步骤」。

## 支持的来源

| 来源 | 回合开始 / 结束 | 待审批、待回答 | 打开会话 | 接入说明 |
| --- | --- | --- | --- | --- |
| Codex | 支持 | 不支持 | 跳转到原会话 | [查看](integrations/codex/README.md) |
| Claude Code | 支持 | 支持 | 打开应用并复制会话 ID | [查看](integrations/claude-code/README.md) |
| Antigravity | 支持 | 不支持 | 打开应用并复制会话 ID | [查看](integrations/antigravity/README.md) |
| DeepSeek Harness | 支持 | 支持 | 跳转到原会话，需配套宿主补丁 | [查看](integrations/deepseek-harness/README.md) |

## 使用提醒

- 点击气泡上的「打开会话」或「打开应用」，或在托盘的「通知」中展开会话后操作。
- 「已发送打开请求」只表示系统接受了请求，不代表来源应用已经定位到该会话。
- 无法直接跳转时，复制会话 ID 到来源应用中查找。Codex CLI 的会话在桌面端可能不存在。
- 「标为已读」和「清空历史」不会解除仍在等待你处理的请求。
- 桌宠关闭期间的提醒会在本机暂存，下次启动时补发，最多保留 24 小时。

## 个性化

- **宠物形象**：内置 ChatGPT娘（默认）、圣诞尼禄、暗黑天使、deepseek 与 Mio，可在设置中导入自己的 `.vrm` 模型。需要自定义表情、动作或特效时，见[宠物包格式](docs/pet-format.md)。
- **外观与声音**：可调整显示大小、动画帧率、音效主题与音量，也可单独静音某个来源。
- **自由活动**：填写 DeepSeek API Key 后，桌宠会在空闲时自主走动和互动。这项功能会调用 DeepSeek API，不配置时不影响任务提醒。

## 已知限制

- Codex 与 Antigravity 不提供待审批、待回答提醒，请留意来源应用自身的提示。
- 只支持同一台电脑、同一登录用户下的会话，不支持 WSL、SSH、容器和云端会话。
- Windows 与 macOS Intel 尚未完成真机全链路验证，各来源在真实会话中的跳转也未全部验证，遇到问题欢迎提交 [Issue](https://github.com/TskFok/codex-pet/issues)。

## 参与开发

开发环境、构建、发布流程与代码结构见[开发指南](CONTRIBUTING.md)。
