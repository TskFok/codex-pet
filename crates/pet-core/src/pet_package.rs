//! 校验、导入并读取 VRM 3D 桌宠模型包（第 2 版清单格式）。
use crate::{
    StorageError,
    paths::{is_link, open_regular, prepare_directory, publish_directory, sync_directory},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fmt,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
};

const MANIFEST_FILE: &str = "pet.json";
const FORMAT_VERSION: u16 = 2;
const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
const MAX_MODEL_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ANIMATION_BYTES: u64 = 4 * 1024 * 1024;
const GLB_MAGIC: &[u8; 4] = b"glTF";
const GLB_CHUNK_JSON: u32 = 0x4E4F_534A;

fn default_scale() -> f32 {
    1.0
}

fn default_camera_fov() -> f32 {
    26.0
}

fn default_camera_distance() -> f32 {
    2.45
}

fn default_camera_target_y() -> f32 {
    0.52
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PetManifest {
    pub version: u16,
    pub id: String,
    pub name: String,
    pub model: ModelSpec,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub expression_map: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub expression_poses: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub animation_overrides: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm_clearance: Option<ArmClearanceConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub helmet_fx: Option<HelmetFxConfig>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HelmetFxConfig {
    pub eye_material_names: Vec<String>,
    pub neutral: HelmetEyeGlowState,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub expressions: BTreeMap<String, HelmetEyeGlowState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub angry_steam: Option<HelmetSteamConfig>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HelmetEyeGlowState {
    pub color: String,
    pub intensity: f32,
    pub pulse_hz: f32,
    pub pulse_amplitude: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flicker: Option<f32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HelmetSteamConfig {
    pub anchor_name: String,
    pub local_offset: [f32; 3],
    pub hole_offsets: Vec<f32>,
    pub trigger_expressions: Vec<String>,
    pub particles_per_second: f32,
    pub speed: f32,
    pub spread: f32,
    pub color: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArmClearanceConfig {
    pub sections: Vec<ArmClearanceSection>,
    pub margin: f32,
    pub smoothing_rate: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub use_mesh_envelope: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skirt_spring: Option<SkirtSpringConfig>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArmClearanceSection {
    pub y: f32,
    pub radius_x: f32,
    pub radius_z: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkirtSpringConfig {
    pub joint_prefixes: Vec<String>,
    pub stiffness_scale: f32,
    pub min_hit_radius: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelSpec {
    pub path: String,
    #[serde(default = "default_scale")]
    pub scale: f32,
    #[serde(default)]
    pub y_offset: f32,
    #[serde(default = "default_camera_fov")]
    pub camera_fov: f32,
    #[serde(default = "default_camera_distance")]
    pub camera_distance: f32,
    #[serde(default = "default_camera_target_y")]
    pub camera_target_y: f32,
}

impl Default for ModelSpec {
    fn default() -> Self {
        Self {
            path: "model.vrm".into(),
            scale: default_scale(),
            y_offset: 0.0,
            camera_fov: default_camera_fov(),
            camera_distance: default_camera_distance(),
            camera_target_y: default_camera_target_y(),
        }
    }
}

/// 窗口像素坐标矩形，供桌面端点击穿透热区与气泡边界校验复用。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrameRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug)]
pub enum PetError {
    DestinationExists(PathBuf),
    FileTooLarge(PathBuf),
    Model(String),
    InvalidManifest(&'static str),
    Io(io::Error),
    Json(serde_json::Error),
    NotFound(String),
    PublishedWithoutSync { path: PathBuf, error: StorageError },
    Storage(StorageError),
    UnsafePath(PathBuf),
}

impl fmt::Display for PetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DestinationExists(path) => write!(f, "宠物包目标已存在：{}", path.display()),
            Self::FileTooLarge(path) => write!(f, "宠物包文件超过大小上限：{}", path.display()),
            Self::Model(message) => write!(f, "3D VRM 模型无效：{message}"),
            Self::InvalidManifest(message) => write!(f, "宠物清单无效：{message}"),
            Self::Io(error) => write!(f, "宠物包文件操作失败：{error}"),
            Self::Json(error) => write!(f, "宠物清单 JSON 无效：{error}"),
            Self::NotFound(id) => write!(f, "未找到已导入的宠物模型：{id}"),
            Self::PublishedWithoutSync { path, error } => {
                write!(
                    f,
                    "宠物包已发布但父目录同步失败（{}）：{error}",
                    path.display()
                )
            }
            Self::Storage(error) => error.fmt(f),
            Self::UnsafePath(path) => write!(f, "不安全的宠物包路径：{}", path.display()),
        }
    }
}

impl std::error::Error for PetError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            Self::Json(error) => Some(error),
            Self::PublishedWithoutSync { error, .. } | Self::Storage(error) => Some(error),
            _ => None,
        }
    }
}

impl From<io::Error> for PetError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<serde_json::Error> for PetError {
    fn from(error: serde_json::Error) -> Self {
        Self::Json(error)
    }
}

impl From<StorageError> for PetError {
    fn from(error: StorageError) -> Self {
        match error {
            StorageError::UnsafePath(path) => Self::UnsafePath(path),
            StorageError::Io(error) => Self::Io(error),
            other => Self::Storage(other),
        }
    }
}

/// 将 3D VRM 宠物包目录或单个 `.vrm` 文件校验并发布到目标包目录。
pub fn import_pet(source: &Path, destination: &Path) -> Result<PetManifest, PetError> {
    import_into(source, destination, None)
}

/// 使用经验证的清单 ID 作为私有图库目录名。
pub fn import_pet_to_library(
    source: &Path,
    library: &Path,
    builtin_id: &str,
) -> Result<PetManifest, PetError> {
    import_pet_to_library_with_reserved(source, library, &[builtin_id])
}

/// 使用经验证的清单 ID 作为图库目录名，并保留所有内置宠物的标识。
pub fn import_pet_to_library_with_reserved(
    source: &Path,
    library: &Path,
    builtin_ids: &[&str],
) -> Result<PetManifest, PetError> {
    import_into(source, library, Some(builtin_ids))
}

fn resolve_deletable_pet(
    library: &Path,
    id: &str,
    builtin_ids: &[&str],
) -> Result<(PathBuf, PathBuf, PetManifest), PetError> {
    if !valid_pet_id(id) {
        return Err(PetError::InvalidManifest("无效的宠物标识"));
    }
    if builtin_ids
        .iter()
        .any(|builtin| id.eq_ignore_ascii_case(builtin))
    {
        return Err(PetError::InvalidManifest("内置桌宠不能删除"));
    }
    match fs::symlink_metadata(library) {
        Ok(meta) if meta.is_dir() && !is_link(&meta) => {}
        Ok(_) => return Err(PetError::UnsafePath(library.to_path_buf())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(PetError::NotFound(id.to_owned()));
        }
        Err(error) => return Err(error.into()),
    }
    let canonical_library = library.canonicalize()?;
    let destination = canonical_library.join(id);
    if destination.parent() != Some(canonical_library.as_path()) {
        return Err(PetError::UnsafePath(destination));
    }
    match fs::symlink_metadata(&destination) {
        Ok(meta) if meta.is_dir() && !is_link(&meta) => {}
        Ok(_) => return Err(PetError::UnsafePath(destination)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(PetError::NotFound(id.to_owned()));
        }
        Err(error) => return Err(error.into()),
    }
    let manifest = describe_pet(&destination)?;
    if manifest.id != id {
        return Err(PetError::InvalidManifest("宠物包目录和注册标识不匹配"));
    }
    Ok((canonical_library, destination, manifest))
}

/// 校验并返回指定已导入宠物包的清单，拒绝内置宠物、非法标识与非目录链接。
pub fn inspect_deletable_pet(
    library: &Path,
    id: &str,
    builtin_ids: &[&str],
) -> Result<PetManifest, PetError> {
    resolve_deletable_pet(library, id, builtin_ids).map(|(_, _, manifest)| manifest)
}

/// 从私有图库中安全删除已导入的宠物包目录，并同步父目录元数据。
pub fn delete_pet_from_library(
    library: &Path,
    id: &str,
    builtin_ids: &[&str],
) -> Result<PetManifest, PetError> {
    let (canonical_library, destination, manifest) =
        resolve_deletable_pet(library, id, builtin_ids)?;
    fs::remove_dir_all(&destination)?;
    sync_directory(&canonical_library)?;
    Ok(manifest)
}

fn default_expression_map() -> BTreeMap<String, String> {
    [
        ("happy", "happy"),
        ("excited", "happy"),
        ("confused", "neutral"),
        ("angry", "angry"),
        ("sad", "sad"),
        ("shy", "relaxed"),
        ("sleepy", "relaxed"),
        ("surprised", "surprised"),
        ("dizzy", "sad"),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v.to_owned()))
    .collect()
}

fn sanitize_id_from_stem(raw: &str) -> String {
    let mut id = String::new();
    let mut last_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || lower == '_' || lower == '-' {
            id.push(lower);
            last_dash = false;
        } else if !last_dash && !id.is_empty() {
            id.push('-');
            last_dash = true;
        }
    }
    let trimmed = id.trim_matches(['-', '.', ' ']);
    if trimmed.is_empty() || !portable_component(trimmed) {
        "custom-vrm-pet".into()
    } else {
        trimmed.to_owned()
    }
}

fn read_single_vrm_source(source: &Path) -> Result<(PetManifest, Vec<u8>, PathBuf), PetError> {
    let canonical = source.canonicalize()?;
    let meta = fs::symlink_metadata(&canonical)?;
    if !meta.is_file() || is_link(&meta) {
        return Err(PetError::UnsafePath(source.to_path_buf()));
    }
    if !has_extension(&canonical, "vrm") {
        return Err(PetError::Model("仅支持导入 .vrm 3D 角色模型".into()));
    }
    let file = open_regular(&canonical, OpenOptions::new().read(true))?;
    if file.metadata()?.len() > MAX_MODEL_BYTES {
        return Err(PetError::FileTooLarge(canonical));
    }
    let mut bytes = Vec::new();
    file.take(MAX_MODEL_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_MODEL_BYTES {
        return Err(PetError::FileTooLarge(canonical));
    }
    let vrm_meta = validate_vrm_glb(&bytes)?;
    let stem = canonical
        .file_stem()
        .and_then(std::ffi::OsStr::to_str)
        .unwrap_or("custom-vrm");
    let id = sanitize_id_from_stem(stem);
    let name = vrm_meta
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| stem.trim().to_owned());
    let name = if name.is_empty() { id.clone() } else { name };
    let manifest = PetManifest {
        version: FORMAT_VERSION,
        id,
        name,
        model: ModelSpec::default(),
        expression_map: default_expression_map(),
        expression_poses: BTreeMap::new(),
        animation_overrides: BTreeMap::new(),
        arm_clearance: None,
        helmet_fx: None,
    };
    manifest.validate()?;
    Ok((manifest, bytes, canonical))
}

fn import_into(
    source: &Path,
    target: &Path,
    builtin_ids: Option<&[&str]>,
) -> Result<PetManifest, PetError> {
    let meta = fs::symlink_metadata(source)?;
    if is_link(&meta) {
        return Err(PetError::UnsafePath(source.to_path_buf()));
    }

    let (manifest, model_bytes, override_files, source_canonical) = if meta.is_file() {
        let (manifest, bytes, canonical) = read_single_vrm_source(source)?;
        (manifest, bytes, Vec::new(), canonical)
    } else if meta.is_dir() {
        let dir = PackageDirectory::open(source)?;
        let manifest: PetManifest =
            serde_json::from_slice(&dir.read_limit(MANIFEST_FILE, MAX_MANIFEST_BYTES)?)?;
        manifest.validate()?;
        let model_bytes = dir.read_limit(&manifest.model.path, MAX_MODEL_BYTES)?;
        validate_vrm_glb(&model_bytes)?;
        let mut overrides = Vec::new();
        for rel in manifest.animation_overrides.values() {
            let anim_bytes = dir.read_limit(rel, MAX_ANIMATION_BYTES)?;
            validate_vrma_glb(&anim_bytes)?;
            overrides.push((rel.clone(), anim_bytes));
        }
        (manifest, model_bytes, overrides, dir.path)
    } else {
        return Err(PetError::UnsafePath(source.to_path_buf()));
    };

    let target = if let Some(builtin_ids) = builtin_ids {
        if builtin_ids
            .iter()
            .any(|id| manifest.id.eq_ignore_ascii_case(id))
        {
            return Err(PetError::InvalidManifest("此标识已由内置桌宠使用"));
        }
        target.join(&manifest.id)
    } else {
        target.to_owned()
    };
    let destination = std::path::absolute(target)?;
    let parent = destination
        .parent()
        .ok_or_else(|| PetError::UnsafePath(destination.clone()))?;
    let name = destination
        .file_name()
        .and_then(std::ffi::OsStr::to_str)
        .filter(|name| portable_component(name))
        .ok_or_else(|| PetError::UnsafePath(destination.clone()))?;
    if destination
        .components()
        .any(|component| component == Component::ParentDir)
    {
        return Err(PetError::UnsafePath(destination));
    }
    check_destination(&source_canonical, &destination)?;

    let manifest_json = serde_json::to_vec_pretty(&manifest)?;
    if manifest_json.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(PetError::FileTooLarge(destination.join(MANIFEST_FILE)));
    }

    prepare_directory(parent)?;
    let parent = parent.canonicalize()?;
    let destination = parent.join(name);
    check_destination(&source_canonical, &destination)?;

    let mut staging = tempfile::Builder::new();
    staging.prefix(".pet-stage-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        staging.permissions(fs::Permissions::from_mode(0o700));
    }
    let staging = staging.tempdir_in(&parent)?;
    write_relative_file(staging.path(), &manifest.model.path, &model_bytes)?;
    for (rel, bytes) in &override_files {
        write_relative_file(staging.path(), rel, bytes)?;
    }
    write_new_file(&staging.path().join(MANIFEST_FILE), &manifest_json)?;
    sync_directory(staging.path())?;
    if let Err(error) = publish_directory(staging.path(), &destination) {
        if error.kind() == io::ErrorKind::AlreadyExists
            || fs::symlink_metadata(&destination).is_ok()
        {
            return Err(PetError::DestinationExists(destination));
        }
        return Err(error.into());
    }
    let _ = staging.keep();
    sync_directory(&parent).map_err(|error| PetError::PublishedWithoutSync {
        path: destination,
        error,
    })?;
    Ok(manifest)
}

/// 读取并校验 VRM 3D 宠物包（包含清单与模型二进制头）。
pub fn load_pet(package: &Path) -> Result<PetManifest, PetError> {
    load_pet_with_model(package).map(|(manifest, _)| manifest)
}

/// 列表展示只需读取并验证元数据。
pub fn describe_pet(package: &Path) -> Result<PetManifest, PetError> {
    let package = PackageDirectory::open(package)?;
    read_manifest(&package)
}

fn read_manifest(package: &PackageDirectory) -> Result<PetManifest, PetError> {
    let manifest: PetManifest =
        serde_json::from_slice(&package.read_limit(MANIFEST_FILE, MAX_MANIFEST_BYTES)?)?;
    manifest.validate()?;
    Ok(manifest)
}

/// 读取并验证 3D 宠物包清单与主 `.vrm` 模型字节。
pub fn load_pet_with_model(package: &Path) -> Result<(PetManifest, Vec<u8>), PetError> {
    let package = PackageDirectory::open(package)?;
    let manifest = read_manifest(&package)?;
    let bytes = package.read_limit(&manifest.model.path, MAX_MODEL_BYTES)?;
    validate_vrm_glb(&bytes)?;
    Ok((manifest, bytes))
}

/// 安全读取宠物包内的模型或 `.vrma` 覆盖动画字节。
pub fn load_pet_file(package: &Path, relative: &str) -> Result<Vec<u8>, PetError> {
    let package = PackageDirectory::open(package)?;
    let manifest = read_manifest(&package)?;
    if relative == manifest.model.path {
        let bytes = package.read_limit(relative, MAX_MODEL_BYTES)?;
        validate_vrm_glb(&bytes)?;
        return Ok(bytes);
    }
    if manifest
        .animation_overrides
        .values()
        .any(|path| path == relative)
    {
        let bytes = package.read_limit(relative, MAX_ANIMATION_BYTES)?;
        validate_vrma_glb(&bytes)?;
        return Ok(bytes);
    }
    Err(PetError::UnsafePath(PathBuf::from(relative)))
}

impl PetManifest {
    fn validate(&self) -> Result<(), PetError> {
        if self.version != FORMAT_VERSION {
            return Err(PetError::InvalidManifest("仅支持第 2 版 VRM 3D 宠物包"));
        }
        if !portable_component(&self.id) || self.name.trim().is_empty() {
            return Err(PetError::InvalidManifest("宠物标识或名称无效"));
        }
        validate_relative_path(&self.model.path)?;
        if !has_extension(Path::new(&self.model.path), "vrm") {
            return Err(PetError::InvalidManifest("3D 角色模型路径必须以 .vrm 结尾"));
        }
        if !self.model.scale.is_finite() || !(0.1..=10.0).contains(&self.model.scale) {
            return Err(PetError::InvalidManifest("模型缩放比例无效"));
        }
        if !self.model.y_offset.is_finite() || !(-2.0..=2.0).contains(&self.model.y_offset) {
            return Err(PetError::InvalidManifest("模型垂直偏移无效"));
        }
        if !self.model.camera_fov.is_finite() || !(10.0..=75.0).contains(&self.model.camera_fov) {
            return Err(PetError::InvalidManifest("相机视角参数无效"));
        }
        if !self.model.camera_distance.is_finite()
            || !(0.5..=12.0).contains(&self.model.camera_distance)
        {
            return Err(PetError::InvalidManifest("相机距离参数无效"));
        }
        if !self.model.camera_target_y.is_finite()
            || !(-2.0..=3.0).contains(&self.model.camera_target_y)
        {
            return Err(PetError::InvalidManifest("相机目标高度参数无效"));
        }
        for (emotion, target) in &self.expression_map {
            if emotion.trim().is_empty() || target.trim().is_empty() {
                return Err(PetError::InvalidManifest("表情映射键或目标不能为空"));
            }
        }
        for (emotion, pose) in &self.expression_poses {
            if emotion.trim().is_empty() || pose != "belly-laugh" {
                return Err(PetError::InvalidManifest("表情联动姿态键或目标无效"));
            }
        }
        for (state, rel_path) in &self.animation_overrides {
            if state.trim().is_empty() {
                return Err(PetError::InvalidManifest("动作覆盖键名不能为空"));
            }
            validate_relative_path(rel_path)?;
            if !has_extension(Path::new(rel_path), "vrma") {
                return Err(PetError::InvalidManifest("覆盖动作文件必须以 .vrma 结尾"));
            }
        }
        if let Some(clearance) = &self.arm_clearance {
            clearance.validate()?;
        }
        if let Some(fx) = &self.helmet_fx {
            fx.validate()?;
        }
        Ok(())
    }
}

const PET_EXPRESSION_IDS: [&str; 11] = [
    "happy",
    "excited",
    "confused",
    "angry",
    "sad",
    "shy",
    "sleepy",
    "surprised",
    "dizzy",
    "smug",
    "wink",
];

impl HelmetFxConfig {
    fn validate(&self) -> Result<(), PetError> {
        if !(1..=16).contains(&self.eye_material_names.len())
            || self
                .eye_material_names
                .iter()
                .any(|name| !valid_fx_name(name))
            || !self.neutral.is_valid()
            || self
                .expressions
                .iter()
                .any(|(id, state)| !PET_EXPRESSION_IDS.contains(&id.as_str()) || !state.is_valid())
        {
            return Err(PetError::InvalidManifest("头盔眼部发光参数无效"));
        }
        if let Some(steam) = &self.angry_steam {
            steam.validate()?;
        }
        Ok(())
    }
}

impl HelmetEyeGlowState {
    fn is_valid(&self) -> bool {
        valid_fx_color(&self.color)
            && (0.0..=16.0).contains(&self.intensity)
            && (0.0..=30.0).contains(&self.pulse_hz)
            && (0.0..=1.0).contains(&self.pulse_amplitude)
            && (0.0..=1.0).contains(&self.flicker.unwrap_or_default())
    }
}

impl HelmetSteamConfig {
    fn validate(&self) -> Result<(), PetError> {
        if !valid_fx_name(&self.anchor_name)
            || self
                .local_offset
                .iter()
                .any(|value| !(-3.0..=3.0).contains(value))
            || !(1..=16).contains(&self.hole_offsets.len())
            || self
                .hole_offsets
                .iter()
                .any(|offset| !(-0.5..=0.5).contains(offset))
            || !(1..=PET_EXPRESSION_IDS.len()).contains(&self.trigger_expressions.len())
            || self
                .trigger_expressions
                .iter()
                .any(|id| !PET_EXPRESSION_IDS.contains(&id.as_str()))
            || !(0.0..=120.0).contains(&self.particles_per_second)
            || !(0.0..=5.0).contains(&self.speed)
            || !(0.0..=1.0).contains(&self.spread)
            || !valid_fx_color(&self.color)
        {
            return Err(PetError::InvalidManifest("头盔排气参数无效"));
        }
        Ok(())
    }
}

fn valid_fx_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= 128
}

fn valid_fx_color(color: &str) -> bool {
    color
        .strip_prefix('#')
        .is_some_and(|rgb| rgb.len() == 6 && rgb.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

impl ArmClearanceConfig {
    fn validate(&self) -> Result<(), PetError> {
        if !(2..=16).contains(&self.sections.len())
            || self.sections.iter().any(|section| {
                !(-3.0..=3.0).contains(&section.y)
                    || !(0.001..=3.0).contains(&section.radius_x)
                    || !(0.001..=3.0).contains(&section.radius_z)
            })
            || self.sections.windows(2).any(|pair| pair[0].y >= pair[1].y)
            || !(0.0..=0.25).contains(&self.margin)
            || !(1.0..=120.0).contains(&self.smoothing_rate)
        {
            return Err(PetError::InvalidManifest("手臂避让包络参数无效"));
        }
        if let Some(spring) = &self.skirt_spring
            && (!(1..=32).contains(&spring.joint_prefixes.len())
                || spring
                    .joint_prefixes
                    .iter()
                    .any(|prefix| prefix.trim().is_empty() || prefix.len() > 128)
                || !(0.1..=1.0).contains(&spring.stiffness_scale)
                || !(0.0..=0.25).contains(&spring.min_hit_radius))
        {
            return Err(PetError::InvalidManifest("侧裙弹簧骨参数无效"));
        }
        Ok(())
    }
}

struct VrmGlbMeta {
    display_name: Option<String>,
}

fn parse_glb_json(bytes: &[u8]) -> Result<serde_json::Value, PetError> {
    if bytes.len() < 28 {
        return Err(PetError::Model("文件过短，不是有效的 GLB 容器".into()));
    }
    if &bytes[0..4] != GLB_MAGIC {
        return Err(PetError::Model("缺少 glTF 二进制魔数".into()));
    }
    let version = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    if version != 2 {
        return Err(PetError::Model(format!("不支持的 GLB 版本：{version}")));
    }
    let declared_len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    if declared_len > bytes.len() || declared_len < 28 {
        return Err(PetError::Model("GLB 头部声明长度与实际文件不符".into()));
    }
    let chunk_len = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    let chunk_type = u32::from_le_bytes(bytes[16..20].try_into().unwrap());
    if chunk_type != GLB_CHUNK_JSON || 20usize.saturating_add(chunk_len) > declared_len {
        return Err(PetError::Model("GLB 首个数据块不是有效的 JSON 块".into()));
    }
    serde_json::from_slice(&bytes[20..20 + chunk_len])
        .map_err(|e| PetError::Model(format!("无法解析 GLB JSON 元数据：{e}")))
}

fn validate_vrm_glb(bytes: &[u8]) -> Result<VrmGlbMeta, PetError> {
    let json = parse_glb_json(bytes)?;
    let extensions = json.get("extensions").and_then(|v| v.as_object());
    let has_vrm1 = extensions.is_some_and(|e| e.contains_key("VRMC_vrm"));
    let has_vrm0 = extensions.is_some_and(|e| e.contains_key("VRM"));
    if !has_vrm1 && !has_vrm0 {
        return Err(PetError::Model(
            "缺少 VRMC_vrm（VRM 1.0）或 VRM（0.x）扩展定义".into(),
        ));
    }
    let display_name = if has_vrm1 {
        json.pointer("/extensions/VRMC_vrm/meta/name")
            .and_then(|v| v.as_str())
            .map(str::to_owned)
    } else {
        json.pointer("/extensions/VRM/meta/title")
            .and_then(|v| v.as_str())
            .map(str::to_owned)
    };
    Ok(VrmGlbMeta { display_name })
}

fn validate_vrma_glb(bytes: &[u8]) -> Result<(), PetError> {
    let json = parse_glb_json(bytes)?;
    let has_ext = json
        .get("extensions")
        .and_then(|v| v.as_object())
        .is_some_and(|e| e.contains_key("VRMC_vrm_animation"));
    if !has_ext {
        return Err(PetError::Model("缺少 VRMC_vrm_animation 扩展定义".into()));
    }
    Ok(())
}

fn has_extension(path: &Path, expected: &str) -> bool {
    path.extension()
        .and_then(std::ffi::OsStr::to_str)
        .is_some_and(|ext| ext.eq_ignore_ascii_case(expected))
}

fn validate_relative_path(relative: &str) -> Result<(), PetError> {
    if relative.is_empty()
        || relative.starts_with('/')
        || relative.ends_with('/')
        || relative.contains('\\')
        || !relative.split('/').all(portable_component)
    {
        return Err(PetError::UnsafePath(PathBuf::from(relative)));
    }
    Ok(())
}

fn write_relative_file(root: &Path, relative: &str, bytes: &[u8]) -> Result<(), PetError> {
    validate_relative_path(relative)?;
    let full = root.join(relative);
    if let Some(parent) = full.parent()
        && parent != root
    {
        fs::create_dir_all(parent)?;
    }
    write_new_file(&full, bytes)
}

fn write_new_file(path: &Path, bytes: &[u8]) -> Result<(), PetError> {
    let mut file = open_regular(path, OpenOptions::new().write(true).create_new(true))?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

fn check_destination(source: &Path, destination: &Path) -> Result<(), PetError> {
    match fs::symlink_metadata(destination) {
        Ok(_) => return Err(PetError::DestinationExists(destination.into())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    for ancestor in destination.ancestors().skip(1) {
        match fs::symlink_metadata(ancestor) {
            Ok(_) => {
                require_directory(ancestor)?;
                if ancestor.canonicalize()?.starts_with(source) {
                    return Err(PetError::UnsafePath(destination.into()));
                }
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

pub fn valid_pet_id(name: &str) -> bool {
    portable_component(name)
}

fn portable_component(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|ch| ch.is_control() || "<>:\"/\\|?*".contains(ch))
    {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ');
    let upper = stem.to_ascii_uppercase();
    if matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return false;
    }
    !upper
        .strip_prefix("COM")
        .or_else(|| upper.strip_prefix("LPT"))
        .is_some_and(|number| {
            matches!(
                number,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

fn require_directory(path: &Path) -> Result<(), PetError> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || is_link(&metadata) {
        return Err(PetError::UnsafePath(path.into()));
    }
    Ok(())
}

struct PackageDirectory {
    path: PathBuf,
    #[cfg(unix)]
    directory: File,
    #[cfg(windows)]
    _directory: File,
}

impl PackageDirectory {
    fn open(path: &Path) -> Result<Self, PetError> {
        let path: PathBuf = path.components().collect();
        #[cfg(unix)]
        {
            use rustix::fs::{CWD, openat};
            use std::os::unix::fs::MetadataExt;

            let directory = File::from(
                openat(CWD, &path, directory_flags(), rustix::fs::Mode::empty())
                    .map_err(|error| package_open_error(&path, error.into()))?,
            );
            let opened = directory.metadata()?;
            let canonical = path.canonicalize()?;
            let named = fs::symlink_metadata(&canonical)?;
            if !opened.is_dir() || (opened.dev(), opened.ino()) != (named.dev(), named.ino()) {
                return Err(PetError::UnsafePath(path));
            }
            Ok(Self {
                path: canonical,
                directory,
            })
        }
        #[cfg(windows)]
        {
            let directory = lock_directory(&path)?;
            let path = directory_path(&directory)?;
            Ok(Self {
                path,
                _directory: directory,
            })
        }
        #[cfg(not(any(unix, windows)))]
        {
            require_directory(&path)?;
            Ok(Self {
                path: path.canonicalize()?,
            })
        }
    }

    fn read_limit(&self, relative: &str, max_bytes: u64) -> Result<Vec<u8>, PetError> {
        validate_relative_path(relative)?;
        let file = self.open_file(relative)?;
        let path = self.path.join(relative);
        if file.metadata()?.len() > max_bytes {
            return Err(PetError::FileTooLarge(path));
        }
        let mut bytes = Vec::new();
        file.take(max_bytes + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > max_bytes {
            return Err(PetError::FileTooLarge(path));
        }
        Ok(bytes)
    }

    #[cfg(unix)]
    fn open_file(&self, relative: &str) -> Result<File, PetError> {
        use crate::paths::require_regular;
        use rustix::fs::{AtFlags, FileType, Mode, OFlags, openat, statat};

        let mut directory = self.directory.try_clone()?;
        let mut path = self.path.clone();
        let mut parts = relative.split('/').peekable();
        while let Some(part) = parts.next() {
            path.push(part);
            if parts.peek().is_none() {
                let metadata =
                    statat(&directory, part, AtFlags::SYMLINK_NOFOLLOW).map_err(io::Error::from)?;
                if !FileType::from_raw_mode(metadata.st_mode).is_file() {
                    return Err(PetError::UnsafePath(path));
                }
                let file = openat(
                    &directory,
                    part,
                    OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
                    Mode::empty(),
                )
                .map_err(|error| package_open_error(&path, error.into()))?;
                let file = File::from(file);
                require_regular(&path, &file.metadata()?)?;
                return Ok(file);
            }
            directory = openat(&directory, part, directory_flags(), Mode::empty())
                .map_err(|error| package_open_error(&path, error.into()))?
                .into();
        }
        Err(PetError::UnsafePath(path))
    }

    #[cfg(not(unix))]
    fn open_file(&self, relative: &str) -> Result<File, PetError> {
        let mut path = self.path.clone();
        #[cfg(windows)]
        let mut directories = Vec::new();
        let mut parts = relative.split('/').peekable();
        while let Some(part) = parts.next() {
            path.push(part);
            if parts.peek().is_some() {
                #[cfg(windows)]
                directories.push(lock_directory(&path)?);
                #[cfg(not(windows))]
                require_directory(&path)?;
            }
        }
        Ok(open_regular(&path, OpenOptions::new().read(true))?)
    }
}

#[cfg(unix)]
fn directory_flags() -> rustix::fs::OFlags {
    use rustix::fs::OFlags;
    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC
}

#[cfg(unix)]
fn package_open_error(path: &Path, error: io::Error) -> PetError {
    if error.kind() == io::ErrorKind::NotADirectory || error.raw_os_error() == Some(libc::ELOOP) {
        PetError::UnsafePath(path.into())
    } else {
        error.into()
    }
}

#[cfg(windows)]
fn lock_directory(path: &Path) -> Result<File, PetError> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE,
    };
    let directory = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES | FILE_TRAVERSE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = directory.metadata()?;
    if !metadata.is_dir() || is_link(&metadata) {
        return Err(PetError::UnsafePath(path.into()));
    }
    Ok(directory)
}

#[cfg(windows)]
fn directory_path(directory: &File) -> io::Result<PathBuf> {
    use std::{
        ffi::OsString,
        os::windows::{ffi::OsStringExt, io::AsRawHandle},
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_NAME_NORMALIZED, GetFinalPathNameByHandleW, VOLUME_NAME_DOS,
    };

    let flags = FILE_NAME_NORMALIZED | VOLUME_NAME_DOS;
    let handle = directory.as_raw_handle();
    let required = unsafe { GetFinalPathNameByHandleW(handle, std::ptr::null_mut(), 0, flags) };
    if required == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut path = vec![0; required as usize];
    let size = unsafe { GetFinalPathNameByHandleW(handle, path.as_mut_ptr(), required, flags) };
    if size == 0 {
        return Err(io::Error::last_os_error());
    }
    if size >= required {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "读取宠物包路径时长度发生变化",
        ));
    }
    path.truncate(size as usize);
    Ok(OsString::from_wide(&path).into())
}
