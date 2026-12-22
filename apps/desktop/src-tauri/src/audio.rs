//! 桌宠程序化音效合成与原生异步播放模块。
//!
//! 为桌面互动、自由活动、专属动作及分级任务提醒提供零外部音频资源依赖的实时 WAV 合成，
//! 支持多种音色主题（治愈萌音、复古像素、极简自然）与按宠物身份自动微调的专属声线。

use crate::settings::SoundPack;
use parking_lot::Mutex;
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::Instant,
};

mod cues;
mod player;
mod score;
mod synth;

pub use cues::{PetSoundCue, SoundCategory};
use player::play_native_wav;
pub use player::shutdown;
pub use synth::{SAMPLE_RATE, VoiceProfile, synthesize_wav, voice_profile_for_pet};

const MAX_WAV_CACHE_ENTRIES: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    pack: SoundPack,
    cue: PetSoundCue,
    volume_pct: u8,
    pet_id: String,
}

#[derive(Default)]
struct AudioInner {
    last_played: HashMap<SoundCategory, Instant>,
    last_cue_at: Option<(PetSoundCue, Instant)>,
    cache: VecDeque<(CacheKey, Arc<[u8]>)>,
}

impl AudioInner {
    fn check_and_record(&mut self, cue: PetSoundCue, now: Instant) -> bool {
        let min_gap = cue.cooldown();
        let category = cue.category();
        // 高潮连招与转晕彩蛋允许抢占普通点击冷却，只防止同毫秒重复触发
        let bypass_category_gap = matches!(
            cue,
            PetSoundCue::Dizzy
                | PetSoundCue::TripleCombo
                | PetSoundCue::DoubleClick
                | PetSoundCue::Feed
                | PetSoundCue::Play
        );
        if let Some((prev_cue, prev_at)) = self.last_cue_at
            && prev_cue == cue
            && now.saturating_duration_since(prev_at) < min_gap
        {
            return false;
        }
        if !bypass_category_gap
            && let Some(&cat_at) = self.last_played.get(&category)
            && now.saturating_duration_since(cat_at) < min_gap
        {
            return false;
        }
        self.last_played.insert(category, now);
        self.last_cue_at = Some((cue, now));
        true
    }

    fn wav_for(
        &mut self,
        cue: PetSoundCue,
        pack: SoundPack,
        volume_pct: u8,
        pet_id: &str,
    ) -> Arc<[u8]> {
        if let Some(pos) = self.cache.iter().position(|(k, _)| {
            k.pack == pack && k.cue == cue && k.volume_pct == volume_pct && k.pet_id == pet_id
        }) {
            let entry = self.cache.remove(pos).unwrap();
            let wav = entry.1.clone();
            self.cache.push_back(entry);
            return wav;
        }
        let wav: Arc<[u8]> =
            synthesize_wav(cue, pack, f64::from(volume_pct) / 100.0, pet_id).into();
        if self.cache.len() >= MAX_WAV_CACHE_ENTRIES {
            self.cache.pop_front();
        }
        self.cache.push_back((
            CacheKey {
                pack,
                cue,
                volume_pct,
                pet_id: pet_id.to_owned(),
            },
            wav.clone(),
        ));
        wav
    }
}

#[derive(Default)]
pub struct AudioRuntime {
    inner: Mutex<AudioInner>,
}

impl AudioRuntime {
    pub fn play(
        &self,
        app: &tauri::AppHandle,
        cue: PetSoundCue,
        pack: SoundPack,
        volume: f64,
        pet_id: &str,
    ) -> Result<(), String> {
        self.dispatch(app, cue, pack, volume, pet_id, false)
    }

    pub fn play_preview(
        &self,
        app: &tauri::AppHandle,
        cue: PetSoundCue,
        pack: SoundPack,
        volume: f64,
        pet_id: &str,
    ) -> Result<(), String> {
        self.dispatch(app, cue, pack, volume, pet_id, true)
    }

    fn dispatch(
        &self,
        app: &tauri::AppHandle,
        cue: PetSoundCue,
        pack: SoundPack,
        volume: f64,
        pet_id: &str,
        bypass_cooldown: bool,
    ) -> Result<(), String> {
        if !volume.is_finite() || volume <= 0.005 {
            return Ok(());
        }
        let volume_pct = (volume.clamp(0.0, 1.0) * 100.0).round() as u8;
        if volume_pct == 0 {
            return Ok(());
        }
        let wav = {
            let mut guard = self.inner.lock();
            if !bypass_cooldown && !guard.check_and_record(cue, Instant::now()) {
                return Ok(());
            }
            guard.wav_for(cue, pack, volume_pct, pet_id)
        };
        play_native_wav(app, wav, cue.category())
    }
}

#[cfg(test)]
mod tests;
