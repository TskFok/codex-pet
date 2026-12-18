#![cfg_attr(windows, windows_subsystem = "windows")]

use pet_bridge::{
    antigravity::{HookEvent, hook_session_id as antigravity_session_id, normalize_antigravity},
    antigravity_install::{
        apply_antigravity_patch, plan_antigravity_install, plan_antigravity_remove,
    },
    claude_code::{hook_session_id as claude_code_session_id, normalize_claude_code},
    claude_code_install::{
        apply_claude_code_patch, plan_claude_code_install, plan_claude_code_remove,
    },
    codex::{MAX_HOOK_BYTES, hook_session_id, normalize_codex},
    delivery::deliver,
    hook_install::{HookPatch, apply_hook_patch, plan_hook_install, plan_hook_remove},
};
use pet_core::{AppPaths, Source, SourceIdentity};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

fn main() {
    let mut args = std::env::args().skip(1);
    let command = args.next();
    if command.as_deref() == Some("harness") {
        if let Err(error) = run_harness(args.collect()) {
            eprintln!("pet-bridge：{}", error.message());
            std::process::exit(error.exit_code());
        }
    } else if command.as_deref() == Some("codex") {
        // 所有 Hook 失败均保持无决定输出，诊断绝不包含宿主原始 JSON。
        if let Err(error) = run_hook(args.collect()) {
            eprintln!("pet-bridge：{error}");
        }
        println!("{{}}");
    } else if command.as_deref() == Some("antigravity") {
        // 即使失败也返回非阻断 JSON，避免卡死 Antigravity 执行循环；诊断绝不包含原始 JSON。
        let arg_list: Vec<String> = args.collect();
        let response = run_antigravity_hook(&arg_list).unwrap_or_else(|error| {
            eprintln!("pet-bridge：{error}");
            antigravity_fallback_response(&arg_list)
        });
        println!("{response}");
    } else if command.as_deref() == Some("claude-code") {
        // 空 stdout + 退出码 0 对所有 Claude Code 事件都是无决定；UserPromptSubmit 的
        // 文本输出会被注入上下文，因此成功与失败都不写 stdout。诊断绝不包含原始 JSON。
        if let Err(error) = run_claude_code_hook(args.collect()) {
            eprintln!("pet-bridge：{error}");
        }
    } else {
        let all: Vec<_> = std::env::args().skip(1).collect();
        if let Err(error) = run_install(&all) {
            eprintln!("pet-bridge：{error}");
            std::process::exit(1);
        }
    }
}

fn options(args: &[String], allowed: &[&str]) -> Result<BTreeMap<String, String>, String> {
    let mut result = BTreeMap::new();
    let mut pairs = args.chunks_exact(2);
    for pair in &mut pairs {
        if !allowed.contains(&pair[0].as_str())
            || pair[1].is_empty()
            || result.insert(pair[0].clone(), pair[1].clone()).is_some()
        {
            return Err("命令行参数无效或重复".into());
        }
    }
    if !pairs.remainder().is_empty() {
        return Err("命令行参数缺少值".into());
    }
    Ok(result)
}
fn required<'a>(values: &'a BTreeMap<String, String>, name: &str) -> Result<&'a str, String> {
    values
        .get(name)
        .map(String::as_str)
        .ok_or_else(|| format!("缺少参数：{name}"))
}
fn uuid(value: &str) -> Result<String, String> {
    uuid::Uuid::parse_str(value)
        .map(|id| id.to_string())
        .map_err(|_| "安装 ID 必须为 UUID".into())
}
fn private_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|_| "无法独占创建输出文件")?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "无法持久化输出文件".into())
}
fn prepare_probe_directory(directory: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(directory).map_err(|_| "无法创建探测目录")?;
    if fs::symlink_metadata(directory)
        .map_err(|_| "无法检查探测目录")?
        .file_type()
        .is_symlink()
    {
        return Err("探测目录不能是符号链接".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(directory)
            .map_err(|_| "无法检查探测目录")?
            .permissions()
            .mode()
            & 0o077
            != 0
        {
            return Err("探测目录只允许当前用户访问".into());
        }
    }
    Ok(())
}
fn probe_identity(directory: &Path) -> Result<String, String> {
    prepare_probe_directory(directory)?;
    let identity = directory.join(".installation-id");
    if !identity.exists() {
        let id = uuid::Uuid::new_v4().to_string();
        let staging = directory.join(format!(".{id}.tmp"));
        private_write(&staging, id.as_bytes())?;
        let result = fs::hard_link(&staging, &identity);
        let _ = fs::remove_file(staging);
        if result.is_err() && !identity.exists() {
            return Err("无法保存探测安装 ID".into());
        }
    }
    if fs::symlink_metadata(&identity)
        .map_err(|_| "无法检查探测安装 ID")?
        .file_type()
        .is_symlink()
    {
        return Err("安装 ID 不能是符号链接".into());
    }
    uuid(&fs::read_to_string(identity).map_err(|_| "无法读取探测安装 ID")?)
}
fn run_hook(args: Vec<String>) -> Result<(), String> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(MAX_HOOK_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取 Hook 输入")?;
    if bytes.len() as u64 > MAX_HOOK_BYTES {
        return Err("Hook 输入超过 8 MiB，已忽略".into());
    }
    let options = options(
        &args,
        &["--probe-dir", "--installation-id", "--instance-id"],
    )?;
    let input: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "Hook 输入不是完整有效 JSON")?;
    let probe = options.get("--probe-dir").map(PathBuf::from);
    let installation_id = match options.get("--installation-id") {
        Some(id) => {
            if let Some(path) = &probe {
                let _ = probe_identity(path)?;
            }
            uuid(id)?
        }
        None => probe_identity(
            probe
                .as_deref()
                .ok_or("缺少安装 ID；探测请显式指定 --probe-dir")?,
        )?,
    };
    let session = hook_session_id(&input)?;
    // 公开 Hook 不提供宿主进程生命周期；使用已知会话作用域，绝不每次调用随机生成实例。
    let instance_id = options
        .get("--instance-id")
        .cloned()
        .unwrap_or_else(|| format!("hook-session:{session}"));
    let identity = SourceIdentity {
        source: Source::Codex,
        installation_id,
        instance_id,
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?
        .as_millis()
        .try_into()
        .map_err(|_| "系统时间溢出")?;
    let events = normalize_codex(&input, &identity, now)?;
    if let Some(directory) = probe {
        for event in events {
            let bytes = serde_json::to_vec(&event).map_err(|_| "事件序列化失败")?;
            private_write(&directory.join(format!("{}.json", event.event_id)), &bytes)?;
        }
    } else if !events.is_empty() {
        let paths = AppPaths::for_user().map_err(|_| "无法定位桌宠数据目录")?;
        for event in events {
            deliver(&event, &paths).map_err(|_| "无法投递 Codex 事件")?;
        }
    }
    if input
        .get("hook_event_name")
        .and_then(serde_json::Value::as_str)
        == Some("PermissionRequest")
    {
        eprintln!("pet-bridge：当前适配器不支持 Codex 精确审批/提问等待及解除，未生成待处理提醒");
    }
    Ok(())
}

fn antigravity_fallback_response(args: &[String]) -> &'static str {
    args.windows(2)
        .find(|pair| pair[0] == "--event")
        .and_then(|pair| HookEvent::parse(&pair[1]).ok())
        .map_or("{}", HookEvent::stdout_response)
}

fn run_antigravity_hook(args: &[String]) -> Result<&'static str, String> {
    let options = options(
        args,
        &[
            "--event",
            "--probe-dir",
            "--installation-id",
            "--instance-id",
        ],
    )?;
    let event = HookEvent::parse(required(&options, "--event")?)?;
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(MAX_HOOK_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取 Hook 输入")?;
    if bytes.len() as u64 > MAX_HOOK_BYTES {
        return Err("Hook 输入超过 8 MiB，已忽略".into());
    }
    let input: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "Hook 输入不是完整有效 JSON")?;
    let probe = options.get("--probe-dir").map(PathBuf::from);
    let installation_id = match options.get("--installation-id") {
        Some(id) => {
            if let Some(path) = &probe {
                let _ = probe_identity(path)?;
            }
            uuid(id)?
        }
        None => probe_identity(
            probe
                .as_deref()
                .ok_or("缺少安装 ID；探测请显式指定 --probe-dir")?,
        )?,
    };
    let session = antigravity_session_id(&input)?;
    let instance_id = options
        .get("--instance-id")
        .cloned()
        .unwrap_or_else(|| format!("hook-session:{session}"));
    let identity = SourceIdentity {
        source: Source::Antigravity,
        installation_id,
        instance_id,
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?
        .as_millis()
        .try_into()
        .map_err(|_| "系统时间溢出")?;
    let events = normalize_antigravity(event, &input, &identity, now)?;
    if let Some(directory) = probe {
        for normalized in events {
            let encoded = serde_json::to_vec(&normalized).map_err(|_| "事件序列化失败")?;
            private_write(
                &directory.join(format!("{}.json", normalized.event_id)),
                &encoded,
            )?;
        }
    } else if !events.is_empty() {
        let paths = AppPaths::for_user().map_err(|_| "无法定位桌宠数据目录")?;
        for normalized in events {
            deliver(&normalized, &paths).map_err(|_| "无法投递 Antigravity 事件")?;
        }
    }
    Ok(event.stdout_response())
}
fn run_claude_code_hook(args: Vec<String>) -> Result<(), String> {
    let options = options(
        &args,
        &["--probe-dir", "--installation-id", "--instance-id"],
    )?;
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(MAX_HOOK_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取 Hook 输入")?;
    if bytes.len() as u64 > MAX_HOOK_BYTES {
        return Err("Hook 输入超过 8 MiB，已忽略".into());
    }
    let input: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "Hook 输入不是完整有效 JSON")?;
    let probe = options.get("--probe-dir").map(PathBuf::from);
    let installation_id = match options.get("--installation-id") {
        Some(id) => {
            if let Some(path) = &probe {
                let _ = probe_identity(path)?;
            }
            uuid(id)?
        }
        None => probe_identity(
            probe
                .as_deref()
                .ok_or("缺少安装 ID；探测请显式指定 --probe-dir")?,
        )?,
    };
    let session = claude_code_session_id(&input)?;
    let instance_id = options
        .get("--instance-id")
        .cloned()
        .unwrap_or_else(|| format!("hook-session:{session}"));
    let identity = SourceIdentity {
        source: Source::ClaudeCode,
        installation_id,
        instance_id,
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?
        .as_millis()
        .try_into()
        .map_err(|_| "系统时间溢出")?;
    if let Some(directory) = probe {
        let events =
            normalize_claude_code(&input, &identity, now, &directory.join(".claude-code"))?;
        for event in events {
            let encoded = serde_json::to_vec(&event).map_err(|_| "事件序列化失败")?;
            private_write(
                &directory.join(format!("{}.json", event.event_id)),
                &encoded,
            )?;
        }
        return Ok(());
    }
    let paths = AppPaths::for_user().map_err(|_| "无法定位桌宠数据目录")?;
    for event in normalize_claude_code(&input, &identity, now, &paths.root.join("claude-code"))? {
        deliver(&event, &paths).map_err(|_| "无法投递 Claude Code 事件")?;
    }
    Ok(())
}

enum HarnessFailure {
    InvalidEvent(&'static str),
    Operation(String),
}

impl HarnessFailure {
    fn exit_code(&self) -> i32 {
        match self {
            Self::InvalidEvent(_) => 2,
            Self::Operation(_) => 1,
        }
    }

    fn message(&self) -> &str {
        match self {
            Self::InvalidEvent(message) => message,
            Self::Operation(message) => message,
        }
    }
}

impl From<String> for HarnessFailure {
    fn from(message: String) -> Self {
        Self::Operation(message)
    }
}

impl From<&str> for HarnessFailure {
    fn from(message: &str) -> Self {
        Self::Operation(message.into())
    }
}

fn run_harness(args: Vec<String>) -> Result<(), HarnessFailure> {
    use sha2::{Digest, Sha256};
    let options = options(&args, &["--probe-dir"])?;
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(pet_core::MAX_EVENT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取Harness规范事件")?;
    let event = pet_core::decode_event(&bytes).map_err(|_| {
        HarnessFailure::InvalidEvent("Harness事件不是受支持的完整统一协议，或超过64KiB")
    })?;
    if event.identity.source != Source::Deepseek {
        return Err(HarnessFailure::InvalidEvent(
            "Harness入口拒绝其他来源的事件",
        ));
    }
    let Some(directory) = options.get("--probe-dir").map(PathBuf::from) else {
        let paths = AppPaths::for_user().map_err(|error| error.to_string())?;
        return deliver(&event, &paths)
            .map(|_| ())
            .map_err(|error| match error {
                pet_core::StorageError::InvalidEvent(_) => {
                    HarnessFailure::InvalidEvent("规范化的Harness事件无法通过协议验证")
                }
                other => HarnessFailure::Operation(other.to_string()),
            });
    };
    prepare_probe_directory(&directory)?;
    let canonical = serde_json::to_vec(&event).map_err(|_| "规范事件序列化失败")?;
    let name = format!("{:x}.json", Sha256::digest(event.event_id.as_bytes()));
    let path = directory.join(name);
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            if !meta.is_file() || meta.file_type().is_symlink() {
                return Err("探测事件文件类型无效".into());
            }
            if fs::read(&path).map_err(|_| "无法核对已有探测事件")? == canonical {
                return Ok(());
            }
            return Err("相同事件标识对应不同内容，未覆盖探测记录".into());
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("无法检查探测事件文件".into()),
    }
    private_write(&path, &canonical)?;
    Ok(())
}
fn read_config(path: &Path) -> Result<Vec<u8>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("无法读取指定配置".into()),
    }
}
fn read_patch(path: &str) -> Result<HookPatch, String> {
    serde_json::from_slice(&fs::read(path).map_err(|_| "无法读取计划清单")?)
        .map_err(|_| "计划清单不是有效 HookPatch".into())
}
fn run_install(args: &[String]) -> Result<(), String> {
    #[derive(PartialEq)]
    enum Host {
        Codex,
        Antigravity,
        ClaudeCode,
    }
    let host = match args.first().map(String::as_str) {
        Some("hooks") => Host::Codex,
        Some("antigravity-hooks") => Host::Antigravity,
        Some("claude-code-hooks") => Host::ClaudeCode,
        _ => {
            return Err("用法：pet-bridge codex|antigravity|claude-code …；或 pet-bridge hooks|antigravity-hooks|claude-code-hooks plan-install|plan-remove|apply --config 路径 …".into());
        }
    };
    let action = args.get(1).map(String::as_str).ok_or("缺少安装操作")?;
    let allowed = match action {
        "plan-install" => vec!["--config", "--bridge", "--plan"],
        "plan-remove" => vec!["--config", "--manifest", "--plan"],
        "apply" => vec!["--config", "--plan"],
        _ => return Err("未知安装操作".into()),
    };
    let options = options(&args[2..], &allowed)?;
    let config = Path::new(required(&options, "--config")?);
    if !config.is_absolute() {
        return Err("配置必须使用绝对路径".into());
    }
    let plan = required(&options, "--plan")?;
    if action == "apply" {
        let patch = read_patch(plan)?;
        match host {
            Host::Antigravity => {
                apply_antigravity_patch(config, &patch)?;
                println!("已应用显式 Antigravity Hook 计划；新会话启动后将自动生效。");
            }
            Host::ClaudeCode => {
                apply_claude_code_patch(config, &patch)?;
                println!("已应用显式 Claude Code Hook 计划；新会话启动后将自动生效。");
            }
            Host::Codex => {
                apply_hook_patch(config, &patch)?;
                println!("已应用显式 Hook 计划；请在 Codex 中检查并信任配置。");
            }
        }
        return Ok(());
    }
    let existing = read_config(config)?;
    let patch = if action == "plan-install" {
        let bridge = Path::new(required(&options, "--bridge")?);
        match host {
            Host::Antigravity => plan_antigravity_install(&existing, bridge)?,
            Host::ClaudeCode => plan_claude_code_install(&existing, bridge)?,
            Host::Codex => plan_hook_install(&existing, bridge)?,
        }
    } else {
        let manifest = read_patch(required(&options, "--manifest")?)?;
        match host {
            Host::Antigravity => plan_antigravity_remove(&existing, &manifest)?,
            Host::ClaudeCode => plan_claude_code_remove(&existing, &manifest)?,
            Host::Codex => plan_hook_remove(&existing, &manifest)?,
        }
    };
    private_write(
        Path::new(plan),
        &serde_json::to_vec_pretty(&patch).map_err(|_| "计划序列化失败")?,
    )?;
    println!(
        "{}",
        String::from_utf8(patch.after_bytes).map_err(|_| "计划编码错误")?
    );
    Ok(())
}
