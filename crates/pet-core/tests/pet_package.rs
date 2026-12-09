use pet_core::{
    AppPaths,
    pet_package::{
        PetError, delete_pet_from_library, describe_pet, import_pet,
        import_pet_to_library_with_reserved, inspect_deletable_pet, load_pet, load_pet_file,
        load_pet_with_model,
    },
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn sandbox() -> (tempfile::TempDir, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    (temp, root)
}

fn build_glb(json_payload: &Value) -> Vec<u8> {
    let mut json_bytes = serde_json::to_vec(json_payload).unwrap();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let total_len = 12 + 8 + json_bytes.len();
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total_len as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    out
}

fn valid_vrm1_bytes(name: &str) -> Vec<u8> {
    build_glb(&json!({
        "asset": { "version": "2.0" },
        "extensionsUsed": ["VRMC_vrm"],
        "extensions": {
            "VRMC_vrm": {
                "specVersion": "1.0",
                "meta": { "name": name }
            }
        }
    }))
}

fn valid_vrma_bytes() -> Vec<u8> {
    build_glb(&json!({
        "asset": { "version": "2.0" },
        "extensionsUsed": ["VRMC_vrm_animation"],
        "extensions": {
            "VRMC_vrm_animation": { "specVersion": "1.0" }
        }
    }))
}

fn vrm_manifest(id: &str, name: &str, model_path: &str) -> Value {
    json!({
        "version": 2,
        "id": id,
        "name": name,
        "model": {
            "path": model_path,
            "scale": 1.0,
            "yOffset": 0.0,
            "cameraFov": 26.0,
            "cameraDistance": 2.45,
            "cameraTargetY": 0.52
        },
        "expressionMap": {
            "happy": "happy",
            "angry": "angry"
        }
    })
}

fn write_manifest(dir: &Path, manifest: &Value) {
    fs::create_dir_all(dir).unwrap();
    fs::write(dir.join("pet.json"), serde_json::to_vec(manifest).unwrap()).unwrap();
}

#[test]
fn imports_real_builtin_vrm_packages_and_validates_files() {
    let (_temp, root) = sandbox();
    let paths = AppPaths::under(&root.join("应用数据"));
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for (id, name) in [
        ("chatgpt-dragon-3d", "ChatGPT娘"),
        ("nero-padoru-3d", "圣诞尼禄"),
        ("dark-angel-3d", "暗黑天使"),
        ("deep-3d", "deepseek"),
        ("mio-3d", "Mio"),
    ] {
        let source = repo.join("pet-output").join(id).join("package");
        let destination = paths.pets.join(id);

        let manifest = import_pet(&source, &destination).unwrap();
        assert_eq!(manifest.version, 2);
        assert_eq!(manifest.id, id);
        assert_eq!(manifest.name, name);
        assert_eq!(manifest.model.path, "model.vrm");

        let (loaded, bytes) = load_pet_with_model(&destination).unwrap();
        assert_eq!(loaded, manifest);
        assert_eq!(&bytes[0..4], b"glTF");
        assert_eq!(describe_pet(&destination).unwrap(), manifest);
        assert_eq!(load_pet_file(&destination, "model.vrm").unwrap(), bytes);
        assert!(matches!(
            load_pet_file(&destination, "../secret.vrm"),
            Err(PetError::UnsafePath(_))
        ));
    }
}

#[test]
fn imports_standalone_vrm_file_and_generates_manifest() {
    let (_temp, root) = sandbox();
    let vrm_path = root.join("My Cute Chibi!.vrm");
    let library = root.join("pets");
    fs::write(&vrm_path, valid_vrm1_bytes("小鲸 3D")).unwrap();

    let manifest =
        import_pet_to_library_with_reserved(&vrm_path, &library, &["chatgpt-dragon-3d"]).unwrap();
    assert_eq!(manifest.version, 2);
    assert_eq!(manifest.id, "my-cute-chibi");
    assert_eq!(manifest.name, "小鲸 3D");
    assert_eq!(manifest.model.path, "model.vrm");
    assert_eq!(
        manifest.expression_map.get("happy").map(String::as_str),
        Some("happy")
    );
    assert_eq!(
        manifest.expression_map.get("sad").map(String::as_str),
        Some("sad")
    );

    let loaded = load_pet(&library.join("my-cute-chibi")).unwrap();
    assert_eq!(loaded, manifest);
}

#[test]
fn library_import_rejects_reserved_builtin_ids_case_insensitively() {
    let (_temp, root) = sandbox();
    let source = root.join("source");
    let library = root.join("pets");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("model.vrm"), valid_vrm1_bytes("冲突测试")).unwrap();

    let reserved = [
        "chatgpt-dragon-3d",
        "nero-padoru-3d",
        "dark-angel-3d",
        "deep-3d",
        "mio-3d",
    ];
    for id in [
        "ChatGPT-Dragon-3D",
        "Nero-Padoru-3D",
        "Dark-Angel-3D",
        "Deep-3D",
        "Mio-3D",
    ] {
        write_manifest(&source, &vrm_manifest(id, "冲突测试", "model.vrm"));
        assert!(matches!(
            import_pet_to_library_with_reserved(&source, &library, &reserved),
            Err(PetError::InvalidManifest("此标识已由内置桌宠使用"))
        ));
    }
    assert!(!library.exists());
}

#[test]
fn chatgpt_dragon_package_manifest_matches_builtin_configuration() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let source = repo.join("pet-output/chatgpt-dragon-3d/package");
    let builtin_manifest = include_str!("../../../apps/desktop/src/assets/chatgpt-dragon-3d.json");
    assert_eq!(
        fs::read_to_string(source.join("pet.json")).unwrap(),
        builtin_manifest
    );
    let manifest = load_pet(&source).unwrap();
    let expected = [
        ("happy", "happy"),
        ("excited", "excited"),
        ("confused", "thinking"),
        ("angry", "angry"),
        ("sad", "sad"),
        ("shy", "relaxed"),
        ("sleepy", "sleepy"),
        ("surprised", "surprised"),
        ("dizzy", "sad"),
        ("smug", "smug"),
        ("wink", "wink"),
    ];
    assert_eq!(manifest.expression_map.len(), expected.len());
    for (id, target) in expected {
        assert_eq!(
            manifest.expression_map.get(id).map(String::as_str),
            Some(target)
        );
    }
    assert!(manifest.arm_clearance.unwrap().skirt_spring.is_some());
}

#[test]
fn nero_padoru_package_manifest_matches_builtin_configuration() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let source = repo.join("pet-output/nero-padoru-3d/package");
    let builtin_manifest = include_str!("../../../apps/desktop/src/assets/nero-padoru-3d.json");
    assert_eq!(
        fs::read_to_string(source.join("pet.json")).unwrap(),
        builtin_manifest
    );
    let manifest = load_pet(&source).unwrap();
    assert_eq!(manifest.id, "nero-padoru-3d");
    assert_eq!(manifest.name, "圣诞尼禄");
    let expected = [
        ("happy", "happy"),
        ("excited", "excited"),
        ("confused", "thinking"),
        ("angry", "angry"),
        ("sad", "sad"),
        ("shy", "relaxed"),
        ("sleepy", "sleepy"),
        ("surprised", "surprised"),
        ("dizzy", "sad"),
        ("smug", "smug"),
        ("wink", "wink"),
    ];
    assert_eq!(manifest.expression_map.len(), expected.len());
    for (id, target) in expected {
        assert_eq!(
            manifest.expression_map.get(id).map(String::as_str),
            Some(target)
        );
    }
    assert!(manifest.arm_clearance.unwrap().skirt_spring.is_some());
}

#[test]
fn rejects_non_vrm_glb_and_legacy_v1_manifest() {
    let (_temp, root) = sandbox();
    let bad_glb = root.join("plain.vrm");
    fs::write(
        &bad_glb,
        build_glb(&json!({ "asset": { "version": "2.0" } })),
    )
    .unwrap();
    assert!(matches!(
        import_pet(&bad_glb, &root.join("out1")),
        Err(PetError::Model(_))
    ));

    let old_v1 = root.join("old-v1");
    write_manifest(
        &old_v1,
        &json!({
            "version": 1,
            "id": "old",
            "name": "旧版",
            "model": { "path": "model.vrm" }
        }),
    );
    fs::write(old_v1.join("model.vrm"), valid_vrm1_bytes("旧版")).unwrap();
    assert!(matches!(
        import_pet(&old_v1, &root.join("out2")),
        Err(PetError::InvalidManifest(_))
    ));
}

#[test]
fn imports_package_with_custom_vrma_override() {
    let (_temp, root) = sandbox();
    let source = root.join("source");
    let mut manifest = vrm_manifest("custom-anim", "带动作覆盖", "models/hero.vrm");
    manifest["animationOverrides"] = json!({ "sit-idle": "anims/sit.vrma" });
    write_manifest(&source, &manifest);
    fs::create_dir_all(source.join("models")).unwrap();
    fs::create_dir_all(source.join("anims")).unwrap();
    fs::write(source.join("models/hero.vrm"), valid_vrm1_bytes("英雄")).unwrap();
    fs::write(source.join("anims/sit.vrma"), valid_vrma_bytes()).unwrap();

    let dest = root.join("pets").join("dest");
    let imported = import_pet(&source, &dest).unwrap();
    assert_eq!(imported.animation_overrides["sit-idle"], "anims/sit.vrma");
    let anim = load_pet_file(&dest, "anims/sit.vrma").unwrap();
    assert_eq!(&anim[0..4], b"glTF");
}

#[test]
fn validates_optional_arm_clearance_and_preserves_it_on_import() {
    let (_temp, root) = sandbox();
    let source = root.join("source");
    let mut manifest = vrm_manifest("skirt", "蓬蓬裙", "model.vrm");
    write_manifest(&source, &manifest);
    fs::write(source.join("model.vrm"), valid_vrm1_bytes("蓬蓬裙")).unwrap();
    let legacy = load_pet(&source).unwrap();
    assert!(legacy.arm_clearance.is_none());
    assert!(
        serde_json::to_value(legacy)
            .unwrap()
            .get("armClearance")
            .is_none()
    );

    let clearance: Value = serde_json::from_str::<Value>(include_str!(
        "../../../apps/desktop/src/assets/chatgpt-dragon-3d.json"
    ))
    .unwrap()["armClearance"]
        .clone();
    manifest["armClearance"] = clearance.clone();
    write_manifest(&source, &manifest);
    let destination = root.join("pets").join("imported");
    let imported = import_pet(&source, &destination).unwrap();
    assert_eq!(load_pet(&destination).unwrap(), imported);
    assert!(imported.arm_clearance.unwrap().skirt_spring.is_some());

    for (path, invalid) in [
        ("/sections/1/y", clearance["sections"][0]["y"].clone()),
        ("/sections/0/radiusX", json!(0)),
        ("/margin", json!(-0.01)),
        ("/smoothingRate", json!(121)),
        ("/skirtSpring/jointPrefixes", json!([""])),
        ("/skirtSpring/stiffnessScale", json!(1.1)),
        ("/skirtSpring/minHitRadius", json!(1.0)),
    ] {
        let mut invalid_clearance = clearance.clone();
        *invalid_clearance.pointer_mut(path).unwrap() = invalid;
        manifest["armClearance"] = invalid_clearance;
        write_manifest(&source, &manifest);
        assert!(matches!(
            load_pet(&source),
            Err(PetError::InvalidManifest(_))
        ));
    }
}

fn helmet_fx_manifest() -> Value {
    let mut manifest = vrm_manifest("helmet", "头盔测试", "model.vrm");
    let neutral = json!({
        "color": "#8A161B", "intensity": 0.75, "pulseHz": 0.7, "pulseAmplitude": 0.2
    });
    manifest["helmetFx"] = json!({
        "eyeMaterialNames": ["HelmetEyeGlow"],
        "neutral": neutral,
        "expressions": {
            "angry": {
                "color": "#FF3124", "intensity": 2.4, "pulseHz": 6.5, "pulseAmplitude": 0.65
            },
            "sad": {
                "color": "#5366BE", "intensity": 0.74, "pulseHz": 0.48, "pulseAmplitude": 0.19
            }
        },
        "angrySteam": {
            "anchorName": "helmet_vent_anchor",
            "localOffset": [0.0, -0.014, 0.171],
            "holeOffsets": [-0.02, -0.007, 0.007, 0.02],
            "triggerExpressions": ["angry"],
            "particlesPerSecond": 76.0,
            "speed": 0.65,
            "spread": 0.17,
            "color": "#EEF4F6"
        }
    });
    manifest
}

#[test]
fn helmet_fx_parses_and_round_trips_as_an_optional_manifest_field() {
    let (_temp, source) = sandbox();
    let configured = helmet_fx_manifest();
    write_manifest(&source, &configured);
    let manifest = describe_pet(&source).unwrap();
    let fx = manifest.helmet_fx.as_ref().unwrap();
    assert_eq!(fx.eye_material_names, ["HelmetEyeGlow"]);
    assert_eq!(fx.expressions["angry"].pulse_hz, 6.5);
    assert_eq!(fx.angry_steam.as_ref().unwrap().hole_offsets.len(), 4);
    let encoded: Value = serde_json::from_str(&serde_json::to_string(&manifest).unwrap()).unwrap();
    assert_eq!(encoded["helmetFx"], configured["helmetFx"]);

    write_manifest(&source, &vrm_manifest("helmet", "头盔测试", "model.vrm"));
    let manifest = describe_pet(&source).unwrap();
    assert!(manifest.helmet_fx.is_none());
    assert!(
        serde_json::to_value(manifest)
            .unwrap()
            .get("helmetFx")
            .is_none()
    );
}

#[test]
fn rejects_invalid_helmet_fx_parameters_and_unknown_fields() {
    let (_temp, source) = sandbox();
    for (pointer, invalid) in [
        ("/neutral/color", json!("#GG0011")),
        ("/neutral/intensity", json!(-0.01)),
        ("/neutral/pulseHz", json!(1e100)),
        ("/neutral/pulseAmplitude", json!(1.01)),
        ("/eyeMaterialNames", json!([])),
        (
            "/expressions",
            json!({"unknown": helmet_fx_manifest()["helmetFx"]["neutral"]}),
        ),
        ("/angrySteam/anchorName", json!(" ")),
        ("/angrySteam/localOffset", json!([0, 1])),
        ("/angrySteam/holeOffsets", json!([])),
        ("/angrySteam/triggerExpressions", json!(["unknown"])),
        ("/angrySteam/particlesPerSecond", json!(-1)),
        ("/angrySteam/speed", json!(-0.1)),
        ("/angrySteam/spread", json!(-0.1)),
        ("/angrySteam/color", json!("white")),
    ] {
        let mut manifest = helmet_fx_manifest();
        *manifest["helmetFx"].pointer_mut(pointer).unwrap() = invalid;
        write_manifest(&source, &manifest);
        assert!(describe_pet(&source).is_err(), "{pointer}");
    }

    for pointer in ["", "/neutral", "/expressions/angry", "/angrySteam"] {
        let mut manifest = helmet_fx_manifest();
        manifest["helmetFx"].pointer_mut(pointer).unwrap()["unexpected"] = json!(true);
        write_manifest(&source, &manifest);
        assert!(
            matches!(describe_pet(&source), Err(PetError::Json(_))),
            "{pointer}"
        );
    }
}

#[test]
fn validates_real_dark_angel_package_with_helmet_fx() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let source = repo.join("pet-output/dark-angel-3d/package");
    let builtin_manifest = include_str!("../../../apps/desktop/src/assets/dark-angel-3d.json");
    assert_eq!(
        fs::read_to_string(source.join("pet.json")).unwrap(),
        builtin_manifest
    );
    let (manifest, bytes) = load_pet_with_model(&source).unwrap();
    assert_eq!(manifest.id, "dark-angel-3d");
    assert_eq!(manifest.name, "暗黑天使");
    assert_eq!(
        manifest.expression_map.get("sad").map(String::as_str),
        Some("sad")
    );
    let fx = manifest.helmet_fx.as_ref().unwrap();
    assert_eq!(fx.expressions.len(), 11);
    assert_eq!(fx.expressions["sad"].color, "#5366BE");
    assert_eq!(
        fx.angry_steam.as_ref().unwrap().trigger_expressions,
        ["angry"]
    );
    assert!(bytes.len() < 32 * 1024 * 1024);
    let (_temp, root) = sandbox();
    let paths = AppPaths::under(&root.join("app-data"));
    assert_eq!(
        import_pet(&source, &paths.pets.join(&manifest.id)).unwrap(),
        manifest
    );
}

#[test]
fn deletes_imported_pet_from_library_and_allows_reimport() {
    let (_temp, root) = sandbox();
    let vrm_path = root.join("Custom Hero.vrm");
    let library = root.join("pets");
    let reserved = ["chatgpt-dragon-3d", "mio-3d"];
    fs::write(&vrm_path, valid_vrm1_bytes("自定义英雄")).unwrap();

    let imported = import_pet_to_library_with_reserved(&vrm_path, &library, &reserved).unwrap();
    assert_eq!(imported.id, "custom-hero");
    assert!(library.join("custom-hero").is_dir());

    let inspected = inspect_deletable_pet(&library, "custom-hero", &reserved).unwrap();
    assert_eq!(inspected, imported);

    let deleted = delete_pet_from_library(&library, "custom-hero", &reserved).unwrap();
    assert_eq!(deleted, imported);
    assert!(!library.join("custom-hero").exists());

    // 删除后再次删除应返回 NotFound
    assert!(matches!(
        delete_pet_from_library(&library, "custom-hero", &reserved),
        Err(PetError::NotFound(_))
    ));

    // 删除后可重新导入同名模型
    let reimported = import_pet_to_library_with_reserved(&vrm_path, &library, &reserved).unwrap();
    assert_eq!(reimported, imported);
    assert!(library.join("custom-hero").is_dir());
}

#[test]
fn library_delete_rejects_builtin_invalid_missing_and_symlink_targets() {
    let (_temp, root) = sandbox();
    let library = root.join("pets");
    let reserved = ["chatgpt-dragon-3d", "mio-3d"];

    // 图库尚不存在时返回 NotFound
    assert!(matches!(
        delete_pet_from_library(&library, "missing-pet", &reserved),
        Err(PetError::NotFound(_))
    ));

    // 拒绝内置宠物（大小写不敏感）
    for id in ["chatgpt-dragon-3d", "ChatGPT-Dragon-3D", "MIO-3D"] {
        assert!(matches!(
            delete_pet_from_library(&library, id, &reserved),
            Err(PetError::InvalidManifest("内置桌宠不能删除"))
        ));
    }

    // 拒绝非法与路径穿越标识
    for bad in ["", "../escape", "a/b", "a\\b", "CON", "bad."] {
        assert!(matches!(
            delete_pet_from_library(&library, bad, &reserved),
            Err(PetError::InvalidManifest("无效的宠物标识"))
        ));
    }

    fs::create_dir_all(&library).unwrap();

    // 拒绝非目录普通文件
    fs::write(library.join("plain-file"), b"not a dir").unwrap();
    assert!(matches!(
        delete_pet_from_library(&library, "plain-file", &reserved),
        Err(PetError::UnsafePath(_))
    ));
    assert!(library.join("plain-file").is_file());

    // 拒绝清单 ID 与目录名不一致的目录
    let mismatched = library.join("folder-name");
    write_manifest(
        &mismatched,
        &vrm_manifest("other-id", "不一致", "model.vrm"),
    );
    assert!(matches!(
        delete_pet_from_library(&library, "folder-name", &reserved),
        Err(PetError::InvalidManifest("宠物包目录和注册标识不匹配"))
    ));
    assert!(mismatched.is_dir());

    // Unix 下拒绝符号链接目录且绝不删除外部目标目录
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let external = root.join("external-target");
        write_manifest(&external, &vrm_manifest("linked-pet", "外链", "model.vrm"));
        symlink(&external, library.join("linked-pet")).unwrap();
        assert!(matches!(
            delete_pet_from_library(&library, "linked-pet", &reserved),
            Err(PetError::UnsafePath(_))
        ));
        assert!(external.join("pet.json").is_file());
    }
}
