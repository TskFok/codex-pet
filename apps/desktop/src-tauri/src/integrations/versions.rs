//! 探测 Codex、Antigravity 与 Claude Code 已安装版本。

#[cfg(target_os = "macos")]
use crate::navigation::system;
#[cfg(target_os = "macos")]
use pet_core::Source;
use std::{
    env,
    io::Read,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

pub(super) fn version(exe: &Path) -> Option<String> {
    if !exe.is_file() {
        return None;
    }
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut data = String::new();
    child
        .stdout
        .take()?
        .take(256)
        .read_to_string(&mut data)
        .ok()?;
    let v = data.trim().strip_prefix("codex-cli ")?;
    if v.len() > 80
        || !v.starts_with(|c: char| c.is_ascii_digit())
        || !v
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c))
    {
        return None;
    }
    Some(v.into())
}
pub(super) fn codex_versions() -> [Option<String>; 2] {
    let cli = env::var_os("PATH")
        .and_then(|p| {
            env::split_paths(&p)
                .filter(|d| d.is_absolute())
                .map(|d| d.join(if cfg!(windows) { "codex.exe" } else { "codex" }))
                .find(|p| p.is_file())
        })
        .and_then(|p| version(&p));
    #[cfg(target_os = "macos")]
    let desktop = version(Path::new(
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
    ));
    #[cfg(not(target_os = "macos"))]
    let desktop = None;
    [cli, desktop]
}
fn parse_cli_version(raw: &str) -> Option<String> {
    let token = raw.lines().next()?.split_whitespace().find_map(|part| {
        let trimmed = part.trim_start_matches('v');
        (trimmed.len() <= 80
            && trimmed.starts_with(|c: char| c.is_ascii_digit())
            && trimmed.contains('.')
            && trimmed
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c)))
        .then_some(trimmed)
    })?;
    Some(token.into())
}
pub(super) fn antigravity_version() -> Option<String> {
    if let Some(cli) = antigravity_cli_version() {
        return Some(cli);
    }
    #[cfg(target_os = "macos")]
    {
        let desktop = system::desktop(Source::Antigravity)?;
        let plist = desktop.path.join("Contents/Info.plist");
        let output = Command::new("/usr/bin/plutil")
            .args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-"])
            .arg(&plist)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let ver = parse_cli_version(&String::from_utf8_lossy(&output.stdout))?;
        let app_name = desktop
            .path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Antigravity");
        Some(format!("{app_name} {ver}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}
fn antigravity_cli_version() -> Option<String> {
    let exe = env::var_os("PATH").and_then(|p| {
        env::split_paths(&p)
            .filter(|d| d.is_absolute())
            .map(|d| d.join(if cfg!(windows) { "agy.exe" } else { "agy" }))
            .find(|p| p.is_file())
    })?;
    let mut cmd = Command::new(&exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut data = String::new();
    child
        .stdout
        .take()?
        .take(256)
        .read_to_string(&mut data)
        .ok()?;
    parse_cli_version(&data)
}
pub(super) fn claude_code_version() -> Option<String> {
    let exe = env::var_os("PATH").and_then(|p| {
        env::split_paths(&p)
            .filter(|d| d.is_absolute())
            .map(|d| {
                d.join(if cfg!(windows) {
                    "claude.exe"
                } else {
                    "claude"
                })
            })
            .find(|p| p.is_file())
    })?;
    let mut cmd = Command::new(&exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut data = String::new();
    child
        .stdout
        .take()?
        .take(256)
        .read_to_string(&mut data)
        .ok()?;
    parse_cli_version(&data)
}
