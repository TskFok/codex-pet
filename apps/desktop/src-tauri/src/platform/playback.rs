use serde::Serialize;
use tauri::{Emitter, Manager};
use tokio::sync::watch;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaybackSignal {
    pub(crate) visible: bool,
    pub(crate) suspended: bool,
    pub(super) revision: u64,
}

impl Default for PlaybackSignal {
    fn default() -> Self {
        Self {
            visible: true,
            suspended: false,
            revision: 0,
        }
    }
}

pub(crate) struct Playback(watch::Sender<PlaybackSignal>);

impl Default for Playback {
    fn default() -> Self {
        Self(watch::Sender::new(PlaybackSignal::default()))
    }
}

impl Playback {
    pub(crate) fn snapshot(&self) -> PlaybackSignal {
        *self.0.borrow()
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub(super) fn subscribe(&self) -> watch::Receiver<PlaybackSignal> {
        self.0.subscribe()
    }

    fn update(&self, visible: Option<bool>, suspended: Option<bool>) -> Option<PlaybackSignal> {
        let mut updated = None;
        self.0.send_if_modified(|state| {
            let visible = visible.unwrap_or(state.visible);
            let suspended = suspended.unwrap_or(state.suspended);
            if (visible, suspended) == (state.visible, state.suspended) {
                return false;
            }
            *state = PlaybackSignal {
                visible,
                suspended,
                revision: state.revision + 1,
            };
            updated = Some(*state);
            true
        });
        updated
    }
}

pub(super) fn set_visible(app: &tauri::AppHandle, visible: bool) {
    emit(app, Some(visible), None);
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn set_suspended(app: &tauri::AppHandle, suspended: bool) {
    emit(app, None, Some(suspended));
}

fn emit(app: &tauri::AppHandle, visible: Option<bool>, suspended: Option<bool>) {
    if let Some(signal) = app.state::<Playback>().update(visible, suspended) {
        let _ = app.emit_to("pet", "pet:playback", signal);
        crate::autonomy::wake(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wake_does_not_show_hidden_pet_and_repeated_power_notices_do_not_advance_revision() {
        let playback = Playback::default();
        assert!(playback.update(None, Some(true)).unwrap().suspended);
        assert!(playback.update(Some(false), None).is_some());
        let wake = playback.update(None, Some(false)).unwrap();
        assert!(!wake.visible);
        assert!(!wake.suspended);
        assert_eq!(wake.revision, 3);
        assert!(playback.update(None, Some(false)).is_none());
    }
}
