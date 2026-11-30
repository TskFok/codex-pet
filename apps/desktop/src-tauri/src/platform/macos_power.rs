use super::playback;
use objc2::{AnyThread, DefinedClass, define_class, msg_send, rc::Retained, sel};
use objc2_app_kit::{
    NSApplicationDidChangeScreenParametersNotification, NSWindow, NSWindowDidMoveNotification,
    NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification,
};
use objc2_foundation::{
    NSNotification, NSNotificationCenter, NSObject, NSObjectNSDelayedPerforming, NSPoint,
};
use std::cell::{Cell, RefCell};
use tauri::Emitter;

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = tauri::AppHandle]
    struct PetPowerObserver;

    impl PetPowerObserver {
        #[unsafe(method(petRestore:))]
        fn restore_position(&self, _notification:&NSNotification) {
            if let Err(error)=super::restore_placement(self.ivars()) {eprintln!("恢复桌宠位置失败：{error}");}
        }
        #[unsafe(method(petDidMove:))]
        fn did_move(&self, notification: &NSNotification) {
            if !super::macos::is_visible() || PROGRAMMATIC_MOVE.get() { return; }
            if let Some(start) = NATIVE_DRAG.get() {
                let Some(window) = notification.object().and_then(|obj| obj.downcast::<NSWindow>().ok()) else {
                    return;
                };
                let origin = window.frame().origin;
                if !PENDING_MOVE.get() && (origin.x - start.x).hypot(origin.y - start.y) < 3.0 {
                    return;
                }
            }
            PENDING_MOVE.set(true);
            super::preview_drag(self.ivars());
            // 原生拖动由 mouseDown 结算。其余移动通知合并后结算。
            unsafe {
                NSObject::cancelPreviousPerformRequestsWithTarget_selector_object(self,sel!(petSave:),None);
                self.performSelector_withObject_afterDelay(sel!(petSave:),None,0.18);
            }
        }
        #[unsafe(method(petSave:))]
        fn save_position(&self, _unused:Option<&NSObject>) {
            if !drag_active() && take_pending_move() {
                let edge = super::finish_drag(self.ivars());
                let _ = self.ivars().emit_to("pet", "pet:drag-end", serde_json::json!({ "edge": edge }));
            }
        }

        #[unsafe(method(petWillSleep:))]
        fn will_sleep(&self, _notification: &NSNotification) {
            playback::set_suspended(self.ivars(), true);
        }

        #[unsafe(method(petDidWake:))]
        fn did_wake(&self, _notification: &NSNotification) {
            if let Err(error)=super::restore_placement(self.ivars()) {eprintln!("恢复桌宠位置失败：{error}");}
            playback::set_suspended(self.ivars(), false);
        }
    }
);

struct PowerWatch {
    center: Retained<NSNotificationCenter>,
    observer: Retained<PetPowerObserver>,
}

impl Drop for PowerWatch {
    fn drop(&mut self) {
        // SAFETY: the center and registered observer are both still retained.
        unsafe {
            NSObject::cancelPreviousPerformRequestsWithTarget(&self.observer);
            self.center.removeObserver(&self.observer);
        }
    }
}

thread_local! {
    static PENDING_MOVE: Cell<bool> = const { Cell::new(false) };
    static NATIVE_DRAG: Cell<Option<NSPoint>> = const { Cell::new(None) };
    static PROGRAMMATIC_MOVE: Cell<bool> = const { Cell::new(false) };
    static WATCH: RefCell<Option<PowerWatch>> = const { RefCell::new(None) };
}

pub(super) fn with_programmatic_move<R>(f: impl FnOnce() -> R) -> R {
    with_value(&PROGRAMMATIC_MOVE, true, f)
}

pub(super) fn with_native_drag<R>(origin: NSPoint, f: impl FnOnce() -> R) -> R {
    with_value(&NATIVE_DRAG, Some(origin), f)
}

pub(super) fn drag_active() -> bool {
    NATIVE_DRAG.get().is_some()
}

fn with_value<T: Copy + 'static, R>(
    cell: &'static std::thread::LocalKey<Cell<T>>,
    value: T,
    f: impl FnOnce() -> R,
) -> R {
    struct Guard<T: Copy + 'static>(&'static std::thread::LocalKey<Cell<T>>, T);
    impl<T: Copy> Drop for Guard<T> {
        fn drop(&mut self) {
            self.0.set(self.1);
        }
    }
    let _guard = Guard(cell, cell.replace(value));
    f()
}

pub(super) fn install(app: &tauri::AppHandle) {
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: NSObject's initializer is called exactly once following ivar initialization.
    let allocated = PetPowerObserver::alloc().set_ivars(app.clone());
    let observer: Retained<PetPowerObserver> = unsafe { msg_send![super(allocated), init] };
    // SAFETY: selectors match the class methods, and WATCH retains the observer until removal.
    unsafe {
        center.addObserver_selector_name_object(
            &observer,
            sel!(petWillSleep:),
            Some(NSWorkspaceWillSleepNotification),
            None,
        );
        center.addObserver_selector_name_object(
            &observer,
            sel!(petDidWake:),
            Some(NSWorkspaceDidWakeNotification),
            None,
        );
    }
    WATCH.with(|watch| *watch.borrow_mut() = Some(PowerWatch { center, observer }));
}

pub(super) fn shutdown() {
    POSITION.with(|watch| watch.borrow_mut().take());
    WATCH.with(|watch| watch.borrow_mut().take());
}

thread_local! { static POSITION: RefCell<Option<PowerWatch>> = const { RefCell::new(None) }; }
pub(super) fn watch_position(app: &tauri::AppHandle, proxy: &NSWindow) {
    let center = NSNotificationCenter::defaultCenter();
    let observer: Retained<PetPowerObserver> = unsafe {
        msg_send![
            super(PetPowerObserver::alloc().set_ivars(app.clone())),
            init
        ]
    };
    // SAFETY: CENTER 和匹配所注册方法的 observer 持有至退出。
    unsafe {
        center.addObserver_selector_name_object(
            &observer,
            sel!(petDidMove:),
            Some(NSWindowDidMoveNotification),
            Some(proxy),
        );
        center.addObserver_selector_name_object(
            &observer,
            sel!(petRestore:),
            Some(NSApplicationDidChangeScreenParametersNotification),
            None,
        );
    }
    POSITION.with(|watch| *watch.borrow_mut() = Some(PowerWatch { center, observer }));
}

pub(super) fn take_pending_move() -> bool {
    PENDING_MOVE.replace(false)
}
