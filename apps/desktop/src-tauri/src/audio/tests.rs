use super::*;
use std::time::Duration;

const SOUND_PACKS: [SoundPack; 3] = [SoundPack::Healing, SoundPack::Retro, SoundPack::Minimal];
const MIO_CUES: [(PetSoundCue, &str, f32, f32); 5] = [
    (PetSoundCue::MioFlute, "mio_flute", 3.8, 4.2),
    (PetSoundCue::MioDiary, "mio_diary", 3.4, 3.8),
    (PetSoundCue::MioDance, "mio_dance", 2.6, 3.2),
    (PetSoundCue::MioRing, "mio_ring", 2.1, 2.5),
    (PetSoundCue::MioEar, "mio_ear", 1.6, 2.0),
];

fn decode_pcm_samples(wav: &[u8]) -> Vec<i16> {
    assert!(wav.len() > 44, "WAV 数据应包含 44 字节头与非空采样");
    assert_eq!(&wav[0..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    assert_eq!(&wav[12..16], b"fmt ");
    assert_eq!(&wav[36..40], b"data");
    let riff_size = u32::from_le_bytes(wav[4..8].try_into().unwrap()) as usize;
    assert_eq!(riff_size + 8, wav.len());
    assert_eq!(u16::from_le_bytes(wav[20..22].try_into().unwrap()), 1);
    assert_eq!(u16::from_le_bytes(wav[22..24].try_into().unwrap()), 1);
    let sr = u32::from_le_bytes(wav[24..28].try_into().unwrap());
    assert_eq!(sr, 44_100);
    assert_eq!(u32::from_le_bytes(wav[28..32].try_into().unwrap()), sr * 2);
    assert_eq!(u16::from_le_bytes(wav[32..34].try_into().unwrap()), 2);
    assert_eq!(u16::from_le_bytes(wav[34..36].try_into().unwrap()), 16);
    let data_bytes = u32::from_le_bytes(wav[40..44].try_into().unwrap()) as usize;
    assert_eq!(data_bytes + 44, wav.len());
    assert_eq!(data_bytes % 2, 0);
    wav[44..]
        .chunks_exact(2)
        .map(|chunk| i16::from_le_bytes([chunk[0], chunk[1]]))
        .collect()
}

fn peak(samples: &[i16]) -> i32 {
    samples
        .iter()
        .map(|&s| i32::from(s).abs())
        .max()
        .unwrap_or(0)
}

fn assert_anti_pop_samples(samples: &[i16], pack: SoundPack, cue: PetSoundCue) {
    assert!(samples.len() >= 2000, "{pack:?}/{cue:?} 采样数过短");
    let peak = peak(samples);
    assert!(
        peak > 900,
        "{pack:?}/{cue:?} 峰值过低 ({peak})，听感接近静音"
    );
    assert_eq!(samples[0], 0, "{pack:?}/{cue:?} 首采样未归零");
    assert_eq!(*samples.last().unwrap(), 0, "{pack:?}/{cue:?} 尾采样未归零");
}

fn peak_between(samples: &[i16], start: f32, end: f32) -> i32 {
    let sample_at = |seconds: f32| (seconds * SAMPLE_RATE as f32).round() as usize;
    peak(&samples[sample_at(start)..sample_at(end)])
}

#[test]
fn all_cues_and_sound_packs_generate_valid_anti_pop_wav_waveforms() {
    for pack in SOUND_PACKS {
        for &cue in PetSoundCue::ALL {
            let wav = synthesize_wav(cue, pack, 0.75, "yueying-cape-dancer");
            let samples = decode_pcm_samples(&wav);
            assert_anti_pop_samples(&samples, pack, cue);
        }
    }
}

#[test]
fn mio_performances_generate_valid_wavs_at_expected_durations() {
    for (cue, name, min_seconds, max_seconds) in MIO_CUES {
        assert!(PetSoundCue::ALL.contains(&cue));
        assert_eq!(serde_json::to_value(cue).unwrap(), name);
        for pack in SOUND_PACKS {
            let samples = decode_pcm_samples(&synthesize_wav(cue, pack, 0.75, "mio-3d"));
            assert_anti_pop_samples(&samples, pack, cue);
            let seconds = samples.len() as f32 / SAMPLE_RATE as f32;
            assert!(
                (min_seconds..=max_seconds).contains(&seconds),
                "{pack:?}/{cue:?} 时长不符 ({seconds:.3}s)"
            );

            let silent = decode_pcm_samples(&synthesize_wav(cue, pack, 0.0, "mio-3d"));
            assert_eq!(silent.len(), samples.len());
            assert_eq!(peak(&silent), 0, "{pack:?}/{cue:?} 零音量仍有信号");

            match cue {
                PetSoundCue::MioFlute => {
                    assert_eq!(peak_between(&samples, 0.0, 0.50), 0);
                    assert!(peak_between(&samples, 0.57, 0.70) > 900);
                    assert!(peak_between(&samples, 3.70, 3.80) > 900);
                }
                PetSoundCue::MioDiary => {
                    assert_eq!(peak_between(&samples, 0.0, 0.50), 0);
                    assert!(peak_between(&samples, 0.50, 0.80) > 180);
                    assert!(peak_between(&samples, 1.20, 1.80) > 900);
                    assert_eq!(peak_between(&samples, 1.84, 2.06), 0);
                    assert!(peak_between(&samples, 2.10, 2.70) > 900);
                    assert!(peak_between(&samples, 3.19, 3.40) > 900);
                }
                _ => {}
            }
        }
    }
}

#[test]
fn different_sound_packs_and_pet_identities_produce_distinct_timbres() {
    let healing = synthesize_wav(
        PetSoundCue::PetHead,
        SoundPack::Healing,
        0.8,
        "yueying-cape-dancer",
    );
    let retro = synthesize_wav(
        PetSoundCue::PetHead,
        SoundPack::Retro,
        0.8,
        "yueying-cape-dancer",
    );
    let minimal = synthesize_wav(
        PetSoundCue::PetHead,
        SoundPack::Minimal,
        0.8,
        "yueying-cape-dancer",
    );
    assert_ne!(healing, retro);
    assert_ne!(healing, minimal);
    assert_ne!(retro, minimal);

    let yueying = synthesize_wav(
        PetSoundCue::Feed,
        SoundPack::Healing,
        0.8,
        "yueying-cape-dancer",
    );
    let big_fish = synthesize_wav(
        PetSoundCue::Feed,
        SoundPack::Healing,
        0.8,
        "deepseek-big-fish",
    );
    let zhizhi = synthesize_wav(
        PetSoundCue::Feed,
        SoundPack::Healing,
        0.8,
        "zhizhi-branch-guardian",
    );
    let custom_a = synthesize_wav(PetSoundCue::Feed, SoundPack::Healing, 0.8, "custom-dragon");
    let custom_a_repeat =
        synthesize_wav(PetSoundCue::Feed, SoundPack::Healing, 0.8, "custom-dragon");
    assert_ne!(yueying, big_fish);
    assert_ne!(yueying, zhizhi);
    assert_ne!(big_fish, zhizhi);
    assert_eq!(
        custom_a, custom_a_repeat,
        "同一导入宠物的声线应保持稳定确定性"
    );
}

#[test]
fn mio_voice_profile_is_distinct_from_other_builtin_voices() {
    let mio = voice_profile_for_pet("mio-3d");
    let mio_feed = synthesize_wav(PetSoundCue::Feed, SoundPack::Healing, 0.8, "mio-3d");
    for pet_id in [
        "yueying-cape-dancer",
        "deepseek-big-fish",
        "zhizhi-branch-guardian",
    ] {
        assert_ne!(mio, voice_profile_for_pet(pet_id));
        assert_ne!(
            mio_feed,
            synthesize_wav(PetSoundCue::Feed, SoundPack::Healing, 0.8, pet_id)
        );
    }
}

#[test]
fn performance_cooldown_is_independent_of_ambient_and_other_categories() {
    for (cue, _, _, _) in MIO_CUES {
        assert_eq!(cue.category(), SoundCategory::Performance);
        assert_eq!(cue.cooldown(), Duration::from_millis(180));
    }

    let mut inner = AudioInner::default();
    let t0 = Instant::now();
    let at = |millis| t0 + Duration::from_millis(millis);
    assert!(inner.check_and_record(PetSoundCue::AmbientMurmur, t0));
    assert!(inner.check_and_record(PetSoundCue::MioFlute, at(10)));
    assert!(!inner.check_and_record(PetSoundCue::MioFlute, at(20)));
    assert!(inner.check_and_record(PetSoundCue::PetHead, at(30)));
    assert!(inner.check_and_record(PetSoundCue::AlertApproval, at(40)));
    assert!(!inner.check_and_record(PetSoundCue::MioDiary, at(189)));
    assert!(inner.check_and_record(PetSoundCue::MioDiary, at(190)));
    assert!(!inner.check_and_record(PetSoundCue::AmbientWave, at(200)));
    assert!(inner.check_and_record(PetSoundCue::AmbientWave, at(3_500)));
}

#[test]
fn zero_volume_produces_silent_pcm_and_cooldown_guards_spam_while_allowing_combos() {
    let silent = synthesize_wav(
        PetSoundCue::TripleCombo,
        SoundPack::Healing,
        0.0,
        "yueying-cape-dancer",
    );
    let samples = decode_pcm_samples(&silent);
    assert!(samples.iter().all(|&s| s == 0));

    let mut inner = AudioInner::default();
    let t0 = Instant::now();
    assert!(inner.check_and_record(PetSoundCue::PetHead, t0));
    // 20ms 内连续同部位普通点击应被节流
    assert!(!inner.check_and_record(PetSoundCue::PokeBody, t0 + Duration::from_millis(20)));
    // 但双击、三连击、转晕彩蛋在间隔后允许突破普通点击冷却
    assert!(inner.check_and_record(PetSoundCue::DoubleClick, t0 + Duration::from_millis(40)));
    assert!(inner.check_and_record(PetSoundCue::Dizzy, t0 + Duration::from_millis(80)));

    // 自由活动轻音效具有数秒级冷却，避免频繁打扰
    assert!(inner.check_and_record(PetSoundCue::AmbientHop, t0));
    assert!(!inner.check_and_record(PetSoundCue::AmbientWave, t0 + Duration::from_millis(800)));
    assert!(inner.check_and_record(PetSoundCue::AmbientWave, t0 + Duration::from_millis(3_600)));

    // 合成缓存命中返回同一 Arc 缓冲区
    let wav1 = inner.wav_for(
        PetSoundCue::Play,
        SoundPack::Healing,
        70,
        "yueying-cape-dancer",
    );
    let wav2 = inner.wav_for(
        PetSoundCue::Play,
        SoundPack::Healing,
        70,
        "yueying-cape-dancer",
    );
    assert!(Arc::ptr_eq(&wav1, &wav2));
}
