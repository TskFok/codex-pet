//! 按音色主题与宠物声线把音符编排合成为 WAV。

use super::{
    cues::PetSoundCue,
    score::{Role, cue_score},
};
use crate::settings::SoundPack;
use std::f32::consts::TAU;

pub const SAMPLE_RATE: u32 = 44_100;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VoiceProfile {
    pub pitch_mul: f32,
    pub tempo_mul: f32,
    pub brightness: f32,
}

pub fn voice_profile_for_pet(pet_id: &str) -> VoiceProfile {
    match pet_id {
        "yueying-cape-dancer" => VoiceProfile {
            pitch_mul: 1.05,
            tempo_mul: 1.0,
            brightness: 1.12,
        },
        "deepseek-big-fish" => VoiceProfile {
            pitch_mul: 0.89,
            tempo_mul: 1.06,
            brightness: 0.86,
        },
        "zhizhi-branch-guardian" => VoiceProfile {
            pitch_mul: 1.12,
            tempo_mul: 0.93,
            brightness: 1.08,
        },
        "mio-3d" => VoiceProfile {
            pitch_mul: 1.0,
            tempo_mul: 1.0,
            brightness: 1.04,
        },
        other => {
            let mut hash: u32 = 2_166_136_261;
            for byte in other.bytes() {
                hash ^= u32::from(byte);
                hash = hash.wrapping_mul(16_777_619);
            }
            let norm = (hash % 1000) as f32 / 999.0;
            let bright_seed = ((hash / 1000) % 100) as f32 / 500.0;
            VoiceProfile {
                pitch_mul: 0.92 + norm * 0.18,
                tempo_mul: 0.96 + (1.0 - norm) * 0.08,
                brightness: 0.92 + bright_seed,
            }
        }
    }
}

#[inline]
fn poly_blep(phase: f32, dt: f32) -> f32 {
    if dt <= 0.0 {
        return 0.0;
    }
    if phase < dt {
        let u = phase / dt;
        u + u - u * u - 1.0
    } else if phase > 1.0 - dt {
        let u = (phase - 1.0) / dt;
        u * u + u + u + 1.0
    } else {
        0.0
    }
}

#[inline]
fn pulse_blep(phase: f32, dt: f32, duty: f32) -> f32 {
    let raw = if phase < duty { 1.0 } else { -1.0 };
    let shifted = (phase + 1.0 - duty).fract();
    (raw + poly_blep(phase, dt) - poly_blep(shifted, dt)) * 0.62
}

#[inline]
fn triangle_8bit(phase: f32) -> f32 {
    let tri = if phase < 0.5 {
        4.0 * phase - 1.0
    } else {
        3.0 - 4.0 * phase
    };
    (tri * 7.5).round() / 7.5
}

#[inline]
fn soft_limit(sample: f32) -> f32 {
    let x = sample * 0.92;
    x / (1.0 + x.abs() * 0.38)
}

struct TextureNoise {
    seed: u32,
    upper_mix: f32,
    lower_mix: f32,
    upper: f32,
    smooth: f32,
    lower: f32,
}

impl TextureNoise {
    fn for_note(role: Role, pack: SoundPack, start_idx: usize) -> Option<Self> {
        let (low_hz, high_hz) = match (role, pack) {
            (Role::Flute, SoundPack::Healing) => (1_100.0, 4_600.0),
            (Role::Flute, SoundPack::Minimal) => (800.0, 2_900.0),
            (Role::Brush, SoundPack::Healing) => (680.0, 3_500.0),
            (Role::Brush, SoundPack::Retro) => (1_000.0, 3_200.0),
            (Role::Brush, SoundPack::Minimal) => (750.0, 2_600.0),
            _ => return None,
        };
        let mix = |hz: f32| 1.0 - (-TAU * hz / SAMPLE_RATE as f32).exp();
        Some(Self {
            seed: start_idx as u32 + 1,
            upper_mix: mix(high_hz),
            lower_mix: mix(low_hz),
            upper: 0.0,
            smooth: 0.0,
            lower: 0.0,
        })
    }

    fn sample(&mut self) -> f32 {
        self.seed ^= self.seed << 13;
        self.seed ^= self.seed >> 17;
        self.seed ^= self.seed << 5;
        let white = self.seed as f32 / 2_147_483_648.0 - 1.0;
        // 两级低通压掉尖锐高频，再扣除慢变化分量，保留气息与纸纤维的带通纹理。
        self.upper += self.upper_mix * (white - self.upper);
        self.smooth += self.upper_mix * (self.upper - self.smooth);
        self.lower += self.lower_mix * (self.smooth - self.lower);
        self.smooth - self.lower
    }
}

fn brush_wave(texture: f32, local_t: f32) -> f32 {
    // 两个不同速率的轻微起伏模拟笔尖压力变化。
    let pressure = 0.83 + 0.12 * (TAU * 17.0 * local_t).sin() + 0.05 * (TAU * 28.0 * local_t).sin();
    texture * pressure
}

fn sample_waveform(
    pack: SoundPack,
    role: Role,
    phase: f32,
    dt: f32,
    local_t: f32,
    brightness: f32,
    texture: f32,
) -> f32 {
    let omega = phase * TAU;
    match pack {
        SoundPack::Healing => match role {
            Role::Chirp => {
                omega.sin() + 0.16 * brightness * (2.0 * omega).sin() * (-4.0 * local_t).exp()
            }
            Role::Bell => {
                let overtone_env = (-6.5 * local_t).exp();
                omega.sin()
                    + 0.24 * brightness * (2.0 * omega).sin() * overtone_env
                    + 0.07 * brightness * (3.0 * omega).sin() * overtone_env * overtone_env
            }
            Role::Sparkle => {
                let shimmer = (-9.0 * local_t).exp();
                omega.sin() * 0.85
                    + 0.28 * brightness * (2.0 * omega).sin() * shimmer
                    + 0.12 * brightness * (4.0 * omega).sin() * shimmer
            }
            Role::SoftThud => omega.sin() + 0.22 * (1.5 * omega).sin() * (-12.0 * local_t).exp(),
            Role::Flute => {
                let breath = 0.025 + 0.17 * (-17.0 * local_t).exp();
                omega.sin()
                    + brightness * (0.14 * (2.0 * omega).sin() + 0.027 * (3.0 * omega).sin())
                    + breath * texture
            }
            Role::Brush => brush_wave(texture, local_t),
        },
        SoundPack::Retro => match role {
            Role::Chirp => pulse_blep(phase, dt, 0.25),
            Role::Bell => pulse_blep(phase, dt, 0.50) * 0.82 + triangle_8bit(phase) * 0.28,
            Role::Sparkle => pulse_blep(phase, dt, 0.125) * 0.9,
            Role::SoftThud => triangle_8bit(phase),
            Role::Flute => {
                0.80 * triangle_8bit((phase + 0.25).fract()) + 0.18 * pulse_blep(phase, dt, 0.50)
            }
            Role::Brush => brush_wave(texture, local_t),
        },
        SoundPack::Minimal => match role {
            Role::Chirp | Role::SoftThud => {
                // 水滴/木琴模态泛音：基频 + 快速衰减的非谐木质泛音
                let modal = (-22.0 * local_t).exp();
                omega.sin() + 0.26 * brightness * (2.76 * omega).sin() * modal
            }
            Role::Bell | Role::Sparkle => {
                // 风铃/拇指琴：清透基频与轻柔高次泛音
                let chime = (-12.0 * local_t).exp();
                omega.sin()
                    + 0.18 * brightness * (2.0 * omega).sin() * chime
                    + 0.08 * brightness * (3.01 * omega).sin() * chime
            }
            Role::Flute => {
                let breath = 0.035 + 0.09 * (-12.0 * local_t).exp();
                omega.sin()
                    + brightness * (0.065 * (2.0 * omega).sin() + 0.040 * (3.0 * omega).sin())
                    + breath * texture
            }
            Role::Brush => brush_wave(texture, local_t),
        },
    }
}

pub fn synthesize_wav(cue: PetSoundCue, pack: SoundPack, volume: f64, pet_id: &str) -> Vec<u8> {
    let clamped_vol = if volume.is_finite() {
        volume.clamp(0.0, 1.0) as f32
    } else {
        0.0
    };
    let perceptual_gain = if clamped_vol <= 0.0 {
        0.0
    } else {
        clamped_vol.powf(1.35)
    };
    let pack_trim = match pack {
        SoundPack::Healing => 0.92,
        SoundPack::Retro => 0.78,
        SoundPack::Minimal => 0.84,
    };
    let profile = voice_profile_for_pet(pet_id);
    let score = cue_score(cue);

    let tail_pad_sec = 0.025;
    let total_sec = score
        .iter()
        .map(|n| (n.start_sec + n.duration_sec) * profile.tempo_mul)
        .fold(0.08_f32, f32::max)
        + tail_pad_sec;
    let total_samples = ((total_sec * SAMPLE_RATE as f32).ceil() as usize).max(64);
    let mut mix = vec![0.0_f32; total_samples];
    let inv_sr = 1.0 / SAMPLE_RATE as f32;

    if perceptual_gain > 0.0 {
        for note in score {
            let start_sec = note.start_sec * profile.tempo_mul;
            let dur_sec = (note.duration_sec * profile.tempo_mul).max(0.025);
            let start_idx = (start_sec * SAMPLE_RATE as f32).round() as usize;
            let len_samples = (dur_sec * SAMPLE_RATE as f32).round() as usize;
            if start_idx >= total_samples || len_samples < 8 {
                continue;
            }
            let end_idx = (start_idx + len_samples).min(total_samples);
            let actual_len = end_idx - start_idx;
            let attack_sec = match (note.role, pack) {
                (Role::Flute | Role::Brush, _) | (_, SoundPack::Healing) => note.attack_sec,
                (_, SoundPack::Retro) => 0.003,
                (_, SoundPack::Minimal) => 0.0035,
            }
            .min(dur_sec * 0.35);
            let release_sec = match note.role {
                Role::Flute => (dur_sec * 0.28).clamp(0.08, 0.17),
                Role::Brush => (dur_sec * 0.30).clamp(0.025, 0.065),
                _ => (dur_sec * 0.26).clamp(0.008, 0.028),
            };
            let decay_mul = match pack {
                SoundPack::Minimal => 1.38,
                SoundPack::Retro => 0.92,
                SoundPack::Healing => 1.0,
            };

            let f_start = (note.freq_start_hz * profile.pitch_mul).clamp(90.0, 6_000.0);
            let f_end = (note.freq_end_hz * profile.pitch_mul).clamp(90.0, 6_000.0);
            let mut phase = 0.0_f32;
            let mut texture = TextureNoise::for_note(note.role, pack, start_idx);

            for i in 0..actual_len {
                let local_t = i as f32 * inv_sr;
                let progress = (local_t / dur_sec).clamp(0.0, 1.0);
                // 复古像素主题按 60Hz 寄存器步进量化音高滑音，还原掌机电子宠物颗粒感
                let pitch_t = match pack {
                    SoundPack::Retro => ((local_t * 60.0).floor() / (dur_sec * 60.0).max(1.0))
                        .clamp(0.0, 1.0)
                        .powf(note.pitch_curve),
                    SoundPack::Minimal => (progress * 0.65).powf(note.pitch_curve),
                    SoundPack::Healing => progress.powf(note.pitch_curve),
                };
                let base_freq = f_start + (f_end - f_start) * pitch_t;
                let vib = if matches!(note.role, Role::Flute) {
                    let swell = (local_t / 0.22).min(1.0);
                    let depth = if pack == SoundPack::Minimal {
                        0.45
                    } else {
                        1.0
                    };
                    1.0 + note.vibrato_depth
                        * depth
                        * swell
                        * (TAU * note.vibrato_hz * local_t).sin()
                } else if note.vibrato_depth > 0.0 && pack != SoundPack::Minimal {
                    1.0 + note.vibrato_depth * (TAU * note.vibrato_hz * local_t).sin()
                } else {
                    1.0
                };
                let dt = (base_freq * vib * inv_sr).clamp(0.000_1, 0.45);
                let texture_sample = texture.as_mut().map_or(0.0, TextureNoise::sample);
                let wave = sample_waveform(
                    pack,
                    note.role,
                    phase,
                    dt,
                    local_t,
                    profile.brightness,
                    texture_sample,
                );
                phase = (phase + dt).fract();

                let attack_env = if local_t < attack_sec && attack_sec > 0.0 {
                    0.5 * (1.0 - (std::f32::consts::PI * local_t / attack_sec).cos())
                } else {
                    1.0
                };
                let sustain_t = (local_t - attack_sec).max(0.0);
                let decay_env = (-note.decay_rate * decay_mul * sustain_t).exp();
                let remaining = dur_sec - local_t;
                let release_env = if remaining < release_sec && release_sec > 0.0 {
                    0.5 * (1.0
                        - (std::f32::consts::PI * (remaining / release_sec).clamp(0.0, 1.0)).cos())
                } else {
                    1.0
                };

                mix[start_idx + i] += wave * note.gain * attack_env * decay_env * release_env;
            }
        }
    }

    // 首尾强制平滑收零，彻底消除声卡唤醒与停止瞬间的爆音
    let fade_samples = 64.min(total_samples / 4).max(1);
    let master = perceptual_gain * pack_trim;
    let mut pcm_bytes = Vec::with_capacity(44 + total_samples * 2);
    write_wav_header(&mut pcm_bytes, total_samples);

    for (idx, &raw) in mix.iter().enumerate() {
        let edge = if idx < fade_samples {
            idx as f32 / fade_samples as f32
        } else if total_samples - 1 - idx < fade_samples {
            (total_samples - 1 - idx) as f32 / fade_samples as f32
        } else {
            1.0
        };
        let shaped = soft_limit(raw * master * edge).clamp(-1.0, 1.0);
        let sample_i16 = (shaped * f32::from(i16::MAX)).round() as i16;
        pcm_bytes.extend_from_slice(&sample_i16.to_le_bytes());
    }

    pcm_bytes
}

fn write_wav_header(out: &mut Vec<u8>, sample_count: usize) {
    let data_bytes = (sample_count * 2) as u32;
    let riff_size = 36_u32.saturating_add(data_bytes);
    let byte_rate = SAMPLE_RATE * 2;
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1_u16.to_le_bytes()); // PCM = 1
    out.extend_from_slice(&1_u16.to_le_bytes()); // Mono = 1 channel
    out.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2_u16.to_le_bytes()); // block align
    out.extend_from_slice(&16_u16.to_le_bytes()); // 16-bit
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
}
