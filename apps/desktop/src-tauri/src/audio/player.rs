//! macOS 与 Windows 的原生异步播放。

use super::cues::SoundCategory;
use std::sync::Arc;

pub fn shutdown(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.run_on_main_thread(macos_player::stop_all_on_main_thread);
    }
    #[cfg(windows)]
    {
        let _ = app;
        windows_player::stop_all();
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = app;
    }
}

pub(super) fn play_native_wav(
    app: &tauri::AppHandle,
    wav: Arc<[u8]>,
    category: SoundCategory,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        app.run_on_main_thread(move || {
            if let Err(err) = macos_player::play_wav_on_main_thread(&wav, category) {
                eprintln!("桌宠音效播放失败：{err}");
            }
        })
        .map_err(|e| format!("无法调度主线程音效播放：{e}"))
    }
    #[cfg(windows)]
    {
        let _ = (app, category);
        windows_player::play_wav(wav);
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, wav, category);
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod macos_player {
    use super::SoundCategory;
    use objc2::{
        msg_send,
        rc::{Allocated, Retained},
        runtime::{AnyClass, AnyObject, Bool},
    };
    use std::{cell::RefCell, collections::VecDeque, ffi::c_void};

    const MAX_ACTIVE_SOUNDS: usize = 6;

    thread_local! {
        static ACTIVE_SOUNDS: RefCell<VecDeque<Retained<AnyObject>>> =
            RefCell::new(VecDeque::with_capacity(MAX_ACTIVE_SOUNDS));
        static ACTIVE_PERFORMANCE_SOUND: RefCell<Option<Retained<AnyObject>>> =
            const { RefCell::new(None) };
    }

    pub fn play_wav_on_main_thread(
        wav_bytes: &[u8],
        category: SoundCategory,
    ) -> Result<(), String> {
        let data_cls = AnyClass::get(c"NSData").ok_or("缺少 NSData 类")?;
        let sound_cls = AnyClass::get(c"NSSound").ok_or("缺少 NSSound 类")?;
        // SAFETY: NSData 立即复制内存中的 WAV 字节；NSSound 在主线程解码合法 RIFF WAV 并异步发声，不创建窗口也不改变焦点。
        unsafe {
            let ns_data: Option<Retained<AnyObject>> = msg_send![
                data_cls,
                dataWithBytes: wav_bytes.as_ptr().cast::<c_void>(),
                length: wav_bytes.len()
            ];
            let ns_data = ns_data.ok_or("无法创建音频 NSData")?;
            let alloc: Allocated<AnyObject> = msg_send![sound_cls, alloc];
            let sound: Option<Retained<AnyObject>> = msg_send![alloc, initWithData: &*ns_data];
            let sound = sound.ok_or("无法解码 WAV 音频数据")?;

            if category == SoundCategory::Performance {
                stop_performance_on_main_thread();
                let started: Bool = msg_send![&*sound, play];
                if started.as_bool() {
                    ACTIVE_PERFORMANCE_SOUND.with(|slot| *slot.borrow_mut() = Some(sound));
                }
                return Ok(());
            }

            ACTIVE_SOUNDS.with(|queue| {
                let mut queue = queue.borrow_mut();
                queue.retain(|existing| {
                    let playing: Bool = msg_send![&**existing, isPlaying];
                    playing.as_bool()
                });
                while queue.len() >= MAX_ACTIVE_SOUNDS {
                    if let Some(oldest) = queue.pop_front() {
                        let _: Bool = msg_send![&*oldest, stop];
                    }
                }
                let started: Bool = msg_send![&*sound, play];
                if started.as_bool() {
                    queue.push_back(sound);
                }
            });
        }
        Ok(())
    }

    fn stop_performance_on_main_thread() {
        if let Some(sound) = ACTIVE_PERFORMANCE_SOUND.with(|slot| slot.borrow_mut().take()) {
            // SAFETY: 槽位仅在主线程访问，取出的 NSSound 引用有效。
            unsafe {
                let _: Bool = msg_send![&*sound, stop];
            }
        }
    }

    pub fn stop_all_on_main_thread() {
        stop_performance_on_main_thread();
        ACTIVE_SOUNDS.with(|queue| {
            let mut queue = queue.borrow_mut();
            while let Some(sound) = queue.pop_front() {
                // SAFETY: 队列仅在主线程访问，所有 NSSound 引用均有效。
                unsafe {
                    let _: Bool = msg_send![&*sound, stop];
                }
            }
        });
    }
}

#[cfg(windows)]
mod windows_player {
    use parking_lot::Mutex;
    use std::{
        collections::VecDeque,
        ffi::c_void,
        sync::{Arc, OnceLock},
    };

    const SND_ASYNC: u32 = 0x0001;
    const SND_NODEFAULT: u32 = 0x0002;
    const SND_MEMORY: u32 = 0x0004;
    const MAX_RETAINED_BUFFERS: usize = 8;

    #[link(name = "winmm")]
    unsafe extern "system" {
        fn PlaySoundW(psz_sound: *const u8, hmod: *mut c_void, fdw_sound: u32) -> i32;
    }

    static BUFFERS: OnceLock<Mutex<VecDeque<Arc<[u8]>>>> = OnceLock::new();

    pub fn play_wav(wav_bytes: Arc<[u8]>) {
        let store =
            BUFFERS.get_or_init(|| Mutex::new(VecDeque::with_capacity(MAX_RETAINED_BUFFERS)));
        let ptr = wav_bytes.as_ptr();
        {
            let mut guard = store.lock();
            if guard.len() >= MAX_RETAINED_BUFFERS {
                guard.pop_front();
            }
            guard.push_back(wav_bytes);
        }
        // SAFETY: WAV 字节由静态环形缓冲保活，SND_MEMORY | SND_ASYNC | SND_NODEFAULT 异步播放且无声卡时不触发系统错误蜂鸣。
        unsafe {
            let _ = PlaySoundW(
                ptr,
                std::ptr::null_mut(),
                SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
            );
        }
    }

    pub fn stop_all() {
        // SAFETY: 传入空指针先终止任何异步播放，再释放缓存的音频块。
        unsafe {
            let _ = PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0);
        }
        if let Some(store) = BUFFERS.get() {
            store.lock().clear();
        }
    }
}
