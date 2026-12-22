//! 音效提示类型、所属类别与冷却时间。

use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SoundCategory {
    Interaction,
    Ambient,
    Performance,
    Alert,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PetSoundCue {
    PetHead,
    PokeBody,
    Dodge,
    TickleFeet,
    DoubleClick,
    TripleCombo,
    Dizzy,
    DizzyRecover,
    Feed,
    Play,
    Showcase,
    DragDrop,
    AmbientHop,
    AmbientWave,
    AmbientMurmur,
    MioFlute,
    MioDiary,
    MioDance,
    MioRing,
    MioEar,
    AlertApproval,
    AlertAnswer,
    AlertComplete,
    AlertFailed,
    AlertInterrupted,
}

impl PetSoundCue {
    pub const ALL: &'static [Self] = &[
        Self::PetHead,
        Self::PokeBody,
        Self::Dodge,
        Self::TickleFeet,
        Self::DoubleClick,
        Self::TripleCombo,
        Self::Dizzy,
        Self::DizzyRecover,
        Self::Feed,
        Self::Play,
        Self::Showcase,
        Self::DragDrop,
        Self::AmbientHop,
        Self::AmbientWave,
        Self::AmbientMurmur,
        Self::MioFlute,
        Self::MioDiary,
        Self::MioDance,
        Self::MioRing,
        Self::MioEar,
        Self::AlertApproval,
        Self::AlertAnswer,
        Self::AlertComplete,
        Self::AlertFailed,
        Self::AlertInterrupted,
    ];

    pub fn category(self) -> SoundCategory {
        match self {
            Self::PetHead
            | Self::PokeBody
            | Self::Dodge
            | Self::TickleFeet
            | Self::DoubleClick
            | Self::TripleCombo
            | Self::Dizzy
            | Self::DizzyRecover
            | Self::Feed
            | Self::Play
            | Self::Showcase
            | Self::DragDrop => SoundCategory::Interaction,
            Self::AmbientHop | Self::AmbientWave | Self::AmbientMurmur => SoundCategory::Ambient,
            Self::MioFlute | Self::MioDiary | Self::MioDance | Self::MioRing | Self::MioEar => {
                SoundCategory::Performance
            }
            Self::AlertApproval
            | Self::AlertAnswer
            | Self::AlertComplete
            | Self::AlertFailed
            | Self::AlertInterrupted => SoundCategory::Alert,
        }
    }

    pub fn cooldown(self) -> Duration {
        match self {
            Self::Dizzy | Self::TripleCombo | Self::DoubleClick | Self::Feed | Self::Play => {
                Duration::from_millis(35)
            }
            Self::PetHead
            | Self::PokeBody
            | Self::Dodge
            | Self::TickleFeet
            | Self::DizzyRecover
            | Self::Showcase
            | Self::DragDrop => Duration::from_millis(65),
            Self::AmbientHop | Self::AmbientWave | Self::AmbientMurmur => {
                Duration::from_millis(3_500)
            }
            Self::MioFlute | Self::MioDiary | Self::MioDance | Self::MioRing | Self::MioEar => {
                Duration::from_millis(180)
            }
            Self::AlertApproval
            | Self::AlertAnswer
            | Self::AlertComplete
            | Self::AlertFailed
            | Self::AlertInterrupted => Duration::from_millis(120),
        }
    }
}
