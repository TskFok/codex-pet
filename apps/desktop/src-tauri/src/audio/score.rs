//! 各音效的音符编排（音高、时值、角色与包络参数）。

use super::cues::PetSoundCue;

#[derive(Clone, Copy)]
pub(super) enum Role {
    Chirp,
    Bell,
    Sparkle,
    SoftThud,
    Flute,
    Brush,
}

#[derive(Clone, Copy)]
pub(super) struct NoteSpec {
    pub(super) start_sec: f32,
    pub(super) duration_sec: f32,
    pub(super) freq_start_hz: f32,
    pub(super) freq_end_hz: f32,
    pub(super) pitch_curve: f32,
    pub(super) vibrato_hz: f32,
    pub(super) vibrato_depth: f32,
    pub(super) attack_sec: f32,
    pub(super) decay_rate: f32,
    pub(super) gain: f32,
    pub(super) role: Role,
}

impl NoteSpec {
    const fn chirp(start: f32, dur: f32, f0: f32, f1: f32, gain: f32) -> Self {
        Self {
            start_sec: start,
            duration_sec: dur,
            freq_start_hz: f0,
            freq_end_hz: f1,
            pitch_curve: 0.72,
            vibrato_hz: 5.5,
            vibrato_depth: 0.006,
            attack_sec: 0.006,
            decay_rate: 6.5,
            gain,
            role: Role::Chirp,
        }
    }

    const fn bell(start: f32, dur: f32, freq: f32, gain: f32) -> Self {
        Self {
            start_sec: start,
            duration_sec: dur,
            freq_start_hz: freq,
            freq_end_hz: freq,
            pitch_curve: 1.0,
            vibrato_hz: 4.5,
            vibrato_depth: 0.003,
            attack_sec: 0.005,
            decay_rate: 7.5,
            gain,
            role: Role::Bell,
        }
    }

    const fn sparkle(start: f32, dur: f32, f0: f32, f1: f32, gain: f32) -> Self {
        Self {
            start_sec: start,
            duration_sec: dur,
            freq_start_hz: f0,
            freq_end_hz: f1,
            pitch_curve: 0.85,
            vibrato_hz: 6.5,
            vibrato_depth: 0.005,
            attack_sec: 0.004,
            decay_rate: 9.0,
            gain,
            role: Role::Sparkle,
        }
    }

    const fn wobble(
        start: f32,
        dur: f32,
        f0: f32,
        f1: f32,
        vib_hz: f32,
        depth: f32,
        gain: f32,
    ) -> Self {
        Self {
            start_sec: start,
            duration_sec: dur,
            freq_start_hz: f0,
            freq_end_hz: f1,
            pitch_curve: 1.0,
            vibrato_hz: vib_hz,
            vibrato_depth: depth,
            attack_sec: 0.006,
            decay_rate: 5.2,
            gain,
            role: Role::Chirp,
        }
    }

    const fn thud(start: f32, dur: f32, f0: f32, f1: f32, gain: f32) -> Self {
        Self {
            start_sec: start,
            duration_sec: dur,
            freq_start_hz: f0,
            freq_end_hz: f1,
            pitch_curve: 0.6,
            vibrato_hz: 0.0,
            vibrato_depth: 0.0,
            attack_sec: 0.004,
            decay_rate: 14.0,
            gain,
            role: Role::SoftThud,
        }
    }

    const fn flute(start: f32, dur: f32, freq: f32, gain: f32) -> Self {
        Self {
            start_sec: start,
            duration_sec: dur,
            freq_start_hz: freq,
            freq_end_hz: freq,
            pitch_curve: 1.0,
            vibrato_hz: 5.2,
            vibrato_depth: 0.0045,
            attack_sec: 0.064,
            decay_rate: 1.15,
            gain,
            role: Role::Flute,
        }
    }

    const fn brush(start: f32, dur: f32, gain: f32) -> Self {
        Self {
            start_sec: start,
            duration_sec: dur,
            freq_start_hz: 0.0,
            freq_end_hz: 0.0,
            pitch_curve: 1.0,
            vibrato_hz: 0.0,
            vibrato_depth: 0.0,
            attack_sec: 0.036,
            decay_rate: 2.8,
            gain,
            role: Role::Brush,
        }
    }
}

const G4: f32 = 392.00;
const A4: f32 = 440.00;
const B4: f32 = 493.88;
const C5: f32 = 523.25;
const D5: f32 = 587.33;
const EB5: f32 = 622.25;
const E5: f32 = 659.25;
const F5: f32 = 698.46;
const FS5: f32 = 739.99;
const G5: f32 = 783.99;
const A5: f32 = 880.00;
const B5: f32 = 987.77;
const C6: f32 = 1046.50;
const CS6: f32 = 1108.73;
const D6: f32 = 1174.66;
const E6: f32 = 1318.51;
const F6: f32 = 1396.91;
const FS6: f32 = 1479.98;
const G6: f32 = 1567.98;

pub(super) fn cue_score(cue: PetSoundCue) -> &'static [NoteSpec] {
    match cue {
        PetSoundCue::PetHead => {
            const {
                &[
                    NoteSpec::chirp(0.00, 0.13, E5, G5, 0.52),
                    NoteSpec::chirp(0.085, 0.17, G5, B5, 0.56),
                    NoteSpec::sparkle(0.11, 0.15, E6, E6, 0.20),
                ]
            }
        }
        PetSoundCue::PokeBody => {
            const {
                &[
                    NoteSpec::chirp(0.00, 0.11, G5, C6, 0.54),
                    NoteSpec::sparkle(0.035, 0.09, E6, E6, 0.18),
                ]
            }
        }
        PetSoundCue::Dodge => {
            const {
                &[
                    NoteSpec::chirp(0.00, 0.085, D5, A5, 0.52),
                    NoteSpec::chirp(0.07, 0.11, G5, E5, 0.46),
                ]
            }
        }
        PetSoundCue::TickleFeet => {
            const {
                &[
                    NoteSpec::chirp(0.00, 0.065, E5, FS5, 0.46),
                    NoteSpec::chirp(0.055, 0.065, G5, A5, 0.48),
                    NoteSpec::chirp(0.11, 0.07, C6, D6, 0.50),
                    NoteSpec::sparkle(0.165, 0.11, E6, G6, 0.44),
                ]
            }
        }
        PetSoundCue::DoubleClick => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.11, C5, 0.50),
                    NoteSpec::bell(0.065, 0.15, G5, 0.54),
                    NoteSpec::sparkle(0.075, 0.14, D6, D6, 0.24),
                ]
            }
        }
        PetSoundCue::TripleCombo => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.085, C5, 0.48),
                    NoteSpec::bell(0.06, 0.085, E5, 0.50),
                    NoteSpec::bell(0.12, 0.095, G5, 0.52),
                    NoteSpec::bell(0.18, 0.22, C6, 0.56),
                    NoteSpec::sparkle(0.19, 0.20, E6, G6, 0.30),
                ]
            }
        }
        PetSoundCue::Dizzy => {
            const {
                &[
                    NoteSpec::wobble(0.00, 0.16, A5, F5, 10.0, 0.042, 0.50),
                    NoteSpec::wobble(0.135, 0.16, FS5, D5, 9.5, 0.045, 0.48),
                    NoteSpec::wobble(0.27, 0.22, EB5, B4, 8.5, 0.048, 0.46),
                ]
            }
        }
        PetSoundCue::DizzyRecover => {
            const { &[NoteSpec::wobble(0.00, 0.17, D5, B4, 7.5, 0.025, 0.36)] }
        }
        PetSoundCue::Feed => {
            const {
                &[
                    NoteSpec::thud(0.00, 0.065, F5, G5, 0.44),
                    NoteSpec::thud(0.08, 0.065, G5, A5, 0.46),
                    NoteSpec::bell(0.17, 0.12, A5, 0.48),
                    NoteSpec::bell(0.24, 0.19, C6, 0.54),
                    NoteSpec::sparkle(0.25, 0.17, F6, F6, 0.26),
                ]
            }
        }
        PetSoundCue::Play => {
            const {
                &[
                    NoteSpec::chirp(0.00, 0.075, G5, A5, 0.48),
                    NoteSpec::chirp(0.07, 0.075, A5, B5, 0.50),
                    NoteSpec::bell(0.145, 0.085, C6, 0.52),
                    NoteSpec::chirp(0.225, 0.16, G5, E6, 0.54),
                ]
            }
        }
        PetSoundCue::Showcase => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.085, D5, 0.46),
                    NoteSpec::bell(0.06, 0.095, A5, 0.50),
                    NoteSpec::sparkle(0.12, 0.17, D6, FS6, 0.46),
                ]
            }
        }
        PetSoundCue::DragDrop => {
            const {
                &[
                    NoteSpec::thud(0.00, 0.08, G4, 293.66, 0.46),
                    NoteSpec::chirp(0.06, 0.15, D5, G5, 0.48),
                ]
            }
        }
        PetSoundCue::AmbientHop => const { &[NoteSpec::chirp(0.00, 0.10, G5, B5, 0.28)] },
        PetSoundCue::AmbientWave => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.075, E5, 0.24),
                    NoteSpec::bell(0.055, 0.10, A5, 0.26),
                ]
            }
        }
        PetSoundCue::AmbientMurmur => const { &[NoteSpec::chirp(0.00, 0.09, D5, FS5, 0.24)] },
        PetSoundCue::MioFlute => {
            const {
                &[
                    // 举笛后进入原创 D 大调五声乐句，交叠起音和气息尾音形成连奏。
                    NoteSpec::flute(0.50, 0.55, D5, 0.40),
                    NoteSpec::flute(0.97, 0.43, E5, 0.42),
                    NoteSpec::flute(1.32, 0.64, A5, 0.45),
                    NoteSpec::flute(1.88, 0.40, B5, 0.38),
                    NoteSpec::flute(2.20, 0.49, FS5, 0.41),
                    NoteSpec::flute(2.61, 0.55, E5, 0.38),
                    NoteSpec::flute(3.08, 0.86, D5, 0.34),
                    NoteSpec::sparkle(3.33, 0.29, A5, D6, 0.13),
                    NoteSpec::bell(3.56, 0.36, E6, 0.11),
                ]
            }
        }
        PetSoundCue::MioDiary => {
            const {
                &[
                    // 翻开纸页、写第一行、抬笔、写第二行，最后轻合本子。
                    NoteSpec::brush(0.50, 0.23, 0.24),
                    NoteSpec::brush(0.65, 0.14, 0.15),
                    NoteSpec::brush(1.18, 0.22, 0.40),
                    NoteSpec::brush(1.35, 0.20, 0.33),
                    NoteSpec::brush(1.52, 0.18, 0.38),
                    NoteSpec::brush(1.66, 0.16, 0.28),
                    NoteSpec::brush(2.08, 0.23, 0.41),
                    NoteSpec::brush(2.25, 0.18, 0.35),
                    NoteSpec::brush(2.41, 0.20, 0.38),
                    NoteSpec::brush(2.57, 0.16, 0.26),
                    NoteSpec::thud(3.19, 0.17, 169.0, 104.0, 0.27),
                    NoteSpec::sparkle(3.25, 0.35, D6, E6, 0.15),
                ]
            }
        }
        PetSoundCue::MioDance => {
            const {
                &[
                    NoteSpec::thud(0.28, 0.12, 190.0, 108.0, 0.29),
                    NoteSpec::bell(0.34, 0.22, D5, 0.33),
                    NoteSpec::thud(0.96, 0.11, 178.0, 106.0, 0.24),
                    NoteSpec::chirp(1.02, 0.19, FS5, A5, 0.31),
                    NoteSpec::thud(1.64, 0.12, 202.0, 114.0, 0.27),
                    NoteSpec::bell(1.70, 0.27, B5, 0.34),
                    NoteSpec::thud(2.32, 0.14, 183.0, 105.0, 0.31),
                    NoteSpec::sparkle(2.38, 0.43, A5, D6, 0.30),
                ]
            }
        }
        PetSoundCue::MioRing => {
            const {
                &[
                    NoteSpec::brush(0.37, 0.31, 0.30),
                    NoteSpec::chirp(0.46, 0.23, A4, G4, 0.11),
                    NoteSpec::bell(0.74, 0.31, A5, 0.36),
                    NoteSpec::sparkle(0.78, 0.29, E6, FS6, 0.15),
                    NoteSpec::bell(1.28, 0.33, D6, 0.36),
                    NoteSpec::sparkle(1.32, 0.28, B5, A5, 0.17),
                    NoteSpec::thud(1.92, 0.15, 204.0, 123.0, 0.26),
                    NoteSpec::bell(1.98, 0.30, D5, 0.22),
                ]
            }
        }
        PetSoundCue::MioEar => {
            const {
                &[
                    NoteSpec::chirp(0.24, 0.16, E5, G5, 0.31),
                    NoteSpec::chirp(0.45, 0.18, A5, B5, 0.33),
                    NoteSpec::brush(0.73, 0.13, 0.24),
                    NoteSpec::brush(0.86, 0.14, 0.16),
                    NoteSpec::bell(1.22, 0.47, D5, 0.22),
                    NoteSpec::sparkle(1.28, 0.32, A5, A5, 0.10),
                ]
            }
        }
        PetSoundCue::AlertApproval => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.10, A5, 0.52),
                    NoteSpec::bell(0.085, 0.095, E5, 0.46),
                    NoteSpec::bell(0.175, 0.20, A5, 0.56),
                    NoteSpec::sparkle(0.18, 0.19, CS6, CS6, 0.28),
                ]
            }
        }
        PetSoundCue::AlertAnswer => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.09, F5, 0.48),
                    NoteSpec::bell(0.08, 0.09, A5, 0.50),
                    NoteSpec::chirp(0.16, 0.17, C6, D6, 0.56),
                ]
            }
        }
        PetSoundCue::AlertComplete => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.09, C5, 0.46),
                    NoteSpec::bell(0.06, 0.095, E5, 0.48),
                    NoteSpec::bell(0.12, 0.11, G5, 0.50),
                    NoteSpec::bell(0.18, 0.23, B5, 0.52),
                    NoteSpec::sparkle(0.185, 0.21, E6, E6, 0.26),
                ]
            }
        }
        PetSoundCue::AlertFailed => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.12, E5, 0.50),
                    NoteSpec::bell(0.105, 0.12, C5, 0.48),
                    NoteSpec::bell(0.21, 0.18, A4, 0.52),
                ]
            }
        }
        PetSoundCue::AlertInterrupted => {
            const {
                &[
                    NoteSpec::bell(0.00, 0.09, G5, 0.46),
                    NoteSpec::bell(0.095, 0.13, D5, 0.46),
                ]
            }
        }
    }
}
