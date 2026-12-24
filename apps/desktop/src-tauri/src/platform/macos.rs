use super::PressStep;
use crate::placement::{
    BOTTOM_BLEED, FrameInWindow, HEIGHT, SIDE_BLEED, WINDOW_HEIGHT, WINDOW_WIDTH, WindowPlacement,
    WorkArea,
};
use crate::windows::{AlphaMask, BubbleHit, BubbleInput, PointerPosition, PointerSample};
use objc2::{DefinedClass, MainThreadOnly, define_class, msg_send, rc::Retained, sel};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSCompositingOperation, NSEvent, NSEventModifierFlags,
    NSRectFillList, NSRectFillUsingOperation, NSResponder, NSScreen, NSView,
    NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView,
    NSWindow, NSWindowOrderingMode, NSWindowStyleMask,
};
use objc2_foundation::{
    MainThreadMarker, NSNumber, NSObject, NSObjectNSDelayedPerforming, NSPoint, NSRect, NSSize,
    NSString,
};
use std::cell::{Cell, RefCell};
use tauri::{
    Emitter, Manager, WebviewWindowBuilder, Wry, utils::config::BackgroundThrottlingPolicy,
};

pub(super) fn configure(
    builder: WebviewWindowBuilder<'_, Wry, tauri::AppHandle>,
) -> WebviewWindowBuilder<'_, Wry, tauri::AppHandle> {
    builder
        .visible(false)
        .accept_first_mouse(true)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
}

/// 按住期间检查左键状态的间隔。
const PRESS_TICK_SECS: f64 = 0.016;

define_class!(
    #[unsafe(super(NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    struct PetProxyWindow;
    impl PetProxyWindow {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool { false }
        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool { false }
        // 默认实现会把窗口压回菜单栏下方。松手时窗口可能仍在上方，需要从原处平滑滑回。
        #[unsafe(method(constrainFrameRect:toScreen:))]
        fn constrain_frame_rect(&self, frame: NSRect, _screen: Option<&NSScreen>) -> NSRect { frame }
    }
);

struct PetInput {
    app: tauri::AppHandle,
    mask: RefCell<AlphaMask>,
    pet_mask: RefCell<Option<AlphaMask>>,
    bubble: RefCell<Option<BubbleInput>>,
    pressed: Cell<Option<BubbleHit>>,
    /// 本次按压若以单击结束，要上报的点击；按在气泡底板上时为空。
    click: RefCell<Option<serde_json::Value>>,
}

define_class!(
    #[unsafe(super(NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = PetInput]
    struct PetInputView;
    impl PetInputView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool { true }
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool { true }
        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _rect: NSRect) {
            NSColor::clearColor().setFill();
            NSRectFillUsingOperation(self.bounds(), NSCompositingOperation::Copy);
            let mask = self.ivars().mask.borrow();
            if mask.runs.is_empty() { return; }
            let sx = self.bounds().size.width / f64::from(mask.width);
            let sy = self.bounds().size.height / f64::from(mask.height);
            let mut rects: Vec<_> = mask.runs.iter().map(|&[y, left, right]| {
                NSRect::new(
                    NSPoint::new(f64::from(left) * sx, f64::from(y) * sy),
                    NSSize::new(f64::from(right - left) * sx, sy),
                )
            }).collect();
            NSColor::colorWithSRGBRed_green_blue_alpha(0., 0., 0., 0.01).setFill();
            // SAFETY: 非空连续矩形数组在同步绘制结束前保持有效。
            unsafe {
                NSRectFillList(std::ptr::NonNull::new(rects.as_mut_ptr()).unwrap(), rects.len() as isize);
            }
        }
        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let flags = event.modifierFlags();
            if flags.contains(NSEventModifierFlags::Control) {
                self.ivars().pressed.set(None);
                self.show_context_menu();
                return;
            }
            let action = self.bubble_action(event);
            self.ivars().pressed.set(action);
            if action.is_some() { return; }
            // 连续快速点击时，上一次按压可能还差一拍才结算。
            self.settle_press();
            crate::autonomy::interrupt_user_activity(&self.ivars().app);
            if let Some(window) = self.window() {
                let point = self.convertPoint_fromView(event.locationInWindow(), None);
                let bounds = self.bounds().size;
                let in_backdrop = self.in_bubble_backdrop(point, bounds);
                let origin = window.frame().origin;
                let click_count = event.clickCount().max(1) as u32;
                let alt_key = flags.contains(NSEventModifierFlags::Option);
                let shift_key = flags.contains(NSEventModifierFlags::Shift);
                #[cfg(debug_assertions)]
                if std::env::var_os("PET_DIAGNOSTICS_DIR").is_some() {
                    eprintln!("桌宠原生按下：{},{}", point.x, point.y);
                }
                let on_pet = !in_backdrop && bounds.width > 0.0 && bounds.height > 0.0;
                self.ivars().click.replace(on_pet.then(|| {
                    // 以定位框为准，点在框外的尾巴上时会超出 [0, 1]。
                    let frame = FrameInWindow::of(bounds.width, bounds.height);
                    serde_json::json!({
                        "x": (point.x - frame.left) / frame.width,
                        "y": point.y / frame.height,
                        "clickCount": click_count,
                        "altKey": alt_key,
                        "shiftKey": shift_key,
                    })
                }));
                // 桌宠可能还在滑向落点，先停下再交给窗口服务器拖动。
                super::take_motion(&self.ivars().app);
                super::macos_power::begin_press(origin);
                GRAB.set(window.frame().size.height - event.locationInWindow().y);
                // 拖动交给窗口服务器后立即返回，且未必再收到 mouseUp，因此轮询左键状态直到松手。
                window.performWindowDragWithEvent(event);
                self.schedule_press_tick();
            }
        }
        #[unsafe(method(petPressTick:))]
        fn press_tick(&self, _unused: Option<&NSObject>) {
            let app = &self.ivars().app;
            let down = NSEvent::pressedMouseButtons() & 1 != 0;
            // 按在气泡底板上时，只有真正拖动才提起。
            let can_hold = self.ivars().click.borrow().is_some();
            let overshoot = if down { drag_overshoot() } else { None };
            let step = super::macos_power::with_press(|press| {
                let lifted = press.lifted;
                press.overshoot(overshoot.unwrap_or_default());
                let started = press.lifted && !lifted;
                (press.tick(down, can_hold, std::time::Instant::now()), started, press.lifted)
            });
            if let (Some((_, started, true)), Some(overshoot)) = (step, overshoot) {
                if started {
                    super::preview_drag(app);
                }
                let bounds = self.bounds().size;
                let frame = FrameInWindow::of(bounds.width, bounds.height);
                super::follow_overshoot(app, overshoot / frame.height);
            }
            let step = step.map(|(step, ..)| step);
            match step {
                Some(PressStep::Settle) => self.settle_press(),
                Some(step) => {
                    if step == PressStep::Lift {
                        super::preview_drag(app);
                    }
                    self.schedule_press_tick();
                }
                None => {}
            }
        }
        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            if let Some(hit) = self.ivars().pressed.take()
                && self.bubble_action(event) == Some(hit)
            {
                let _ = self.ivars().app.emit_to(
                    "pet",
                    "pet:bubble-action",
                    serde_json::json!({
                        "stamp": hit.stamp,
                        "bubble": hit.bubble,
                        "action": hit.action,
                    }),
                );
            }
        }
        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, _event: &NSEvent) {
            self.ivars().pressed.set(None);
            self.show_context_menu();
        }
    }
);

impl PetInputView {
    fn schedule_press_tick(&self) {
        // SAFETY: 选择子由本类实现，参数可空；延迟调用期间 run loop 持有 self。
        unsafe {
            self.performSelector_withObject_afterDelay(sel!(petPressTick:), None, PRESS_TICK_SECS);
        }
    }

    /// 松手：提起过就放下，否则算作单击。
    fn settle_press(&self) {
        let Some(press) = super::macos_power::end_press() else {
            return;
        };
        // SAFETY: 只取消本对象登记的延迟调用。
        unsafe {
            NSObject::cancelPreviousPerformRequestsWithTarget_selector_object(
                self,
                sel!(petPressTick:),
                None,
            );
        }
        let app = &self.ivars().app;
        let click = self.ivars().click.take();
        if press.lifted {
            super::macos_power::take_pending_move();
            super::end_drag(app, press.moved);
        } else {
            super::resume_glide(app, 0);
            if let Some(click) = click {
                let _ = app.emit_to("pet", "pet:click", click);
            }
        }
    }

    fn show_context_menu(&self) {
        let app = self.ivars().app.clone();
        if let Err(error) = crate::tray::show_pet_context_menu(&app) {
            eprintln!("显示桌宠右键菜单失败：{error}");
        }
    }

    fn bubble_action(&self, event: &NSEvent) -> Option<BubbleHit> {
        let bubble = self.ivars().bubble.borrow();
        let bubble = bubble.as_ref()?;
        let point = self.convertPoint_fromView(event.locationInWindow(), None);
        let bounds = self.bounds().size;
        if bounds.width <= 0.0 || bounds.height <= 0.0 {
            return None;
        }
        let mask = self.ivars().mask.borrow();
        bubble.action_at(
            point.x * f64::from(mask.width) / bounds.width,
            point.y * f64::from(mask.height) / bounds.height,
        )
    }

    fn in_bubble_backdrop(&self, point: NSPoint, bounds: NSSize) -> bool {
        if bounds.width <= 0.0 || bounds.height <= 0.0 {
            return false;
        }
        let bubble = self.ivars().bubble.borrow();
        let Some(bubble) = bubble.as_ref() else {
            return false;
        };
        let mask = self.ivars().mask.borrow();
        bubble.contains_backdrop(
            point.x * f64::from(mask.width) / bounds.width,
            point.y * f64::from(mask.height) / bounds.height,
        )
    }
}

fn create_blur_view(mtm: MainThreadMarker, content: &NSView) -> Retained<NSVisualEffectView> {
    let effect = NSVisualEffectView::initWithFrame(
        NSVisualEffectView::alloc(mtm),
        NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0)),
    );
    effect.setMaterial(NSVisualEffectMaterial::Popover);
    effect.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
    effect.setState(NSVisualEffectState::Active);
    effect.setWantsLayer(true);
    if let Some(layer) = effect.layer() {
        layer.setMasksToBounds(true);
    }
    effect.setHidden(true);
    content.addSubview_positioned_relativeTo(&effect, NSWindowOrderingMode::Below, None);
    effect
}

struct ProxyPair {
    proxy: Retained<PetProxyWindow>,
    renderer: Retained<NSWindow>,
    view: Retained<PetInputView>,
    blurs: Vec<Retained<NSVisualEffectView>>,
    frame: Option<pet_core::pet_package::FrameRect>,
}
impl Drop for ProxyPair {
    fn drop(&mut self) {
        for blur in self.blurs.drain(..) {
            blur.removeFromSuperview();
        }
        self.proxy.removeChildWindow(&self.renderer);
        self.proxy.orderOut(None);
        self.proxy.close();
    }
}
thread_local! {
    static PROXY: RefCell<Option<ProxyPair>> = const { RefCell::new(None) };
    /// 按下时鼠标离窗口上缘的距离。
    static GRAB: Cell<f64> = const { Cell::new(0.) };
}

/// 窗口被菜单栏挡住后，鼠标还继续向上走了多远。
fn drag_overshoot() -> Option<f64> {
    let proxy = PROXY.with(|state| state.borrow().as_ref().map(|pair| pair.proxy.clone()))?;
    let frame = proxy.frame();
    let visible = proxy.screen()?.visibleFrame();
    let work_top = visible.origin.y + visible.size.height;
    Some(crate::placement::drag_overshoot(
        work_top - (NSEvent::mouseLocation().y + GRAB.get()),
        work_top - (frame.origin.y + frame.size.height),
    ))
}

pub(super) fn install_input(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let mtm = MainThreadMarker::new().expect("输入代理必须在主线程安装");
    // SAFETY: setup 主线程借用 Tauri 拥有的有效 NSWindow，并为窗口组显式增加强引用。
    let native = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
    let renderer = unsafe { Retained::retain(native as *const NSWindow as *mut NSWindow) }
        .expect("有效窗口指针");
    let proxy: Retained<PetProxyWindow> = unsafe {
        msg_send![PetProxyWindow::alloc(mtm), initWithContentRect:native.frame(), styleMask:NSWindowStyleMask::Borderless, backing:NSBackingStoreType::Buffered, defer:false]
    };
    unsafe {
        proxy.setReleasedWhenClosed(false);
    }
    proxy.setOpaque(false);
    proxy.setBackgroundColor(Some(&NSColor::clearColor()));
    proxy.setHasShadow(false);
    proxy.setLevel(native.level());
    let input = PetInput {
        app: window.app_handle().clone(),
        mask: RefCell::default(),
        pet_mask: RefCell::default(),
        bubble: RefCell::default(),
        pressed: Cell::default(),
        click: RefCell::default(),
    };
    let view: Retained<PetInputView> = unsafe {
        msg_send![super(PetInputView::alloc(mtm).set_ivars(input)), initWithFrame:NSRect::new(NSPoint::new(0.0,0.0),native.frame().size)]
    };
    proxy.setContentView(Some(&view));
    let blurs = renderer
        .contentView()
        .map(|content| vec![create_blur_view(mtm, &content)])
        .unwrap_or_default();
    native.setIgnoresMouseEvents(true);
    // 代理是 parent，WindowServer 拖动 parent 时自动移动 Canvas child。
    unsafe {
        proxy.addChildWindow_ordered(native, NSWindowOrderingMode::Above);
    }
    super::macos_power::watch_position(window.app_handle(), &proxy);
    PROXY.with(|state| {
        *state.borrow_mut() = Some(ProxyPair {
            proxy,
            renderer,
            view,
            blurs,
            frame: None,
        })
    });
    Ok(())
}

pub(super) fn is_visible() -> bool {
    PROXY.with(|state| {
        state
            .borrow()
            .as_ref()
            .is_some_and(|pair| pair.proxy.isVisible())
    })
}

pub(super) fn set_visible(visible: bool) -> tauri::Result<()> {
    if MainThreadMarker::new().is_none() {
        return Err(std::io::Error::other("窗口组显隐必须在主线程操作").into());
    }
    PROXY.with(|state| {
        if let Some(pair) = state.borrow().as_ref() {
            if visible {
                pair.proxy.orderFrontRegardless();
                pair.renderer.orderFrontRegardless();
            } else {
                pair.proxy.orderOut(None);
            }
        }
    });
    Ok(())
}
pub(super) fn shutdown_input() {
    let pair = PROXY.with(|state| state.borrow_mut().take());
    drop(pair);
}

pub(super) fn sample_pointer() -> Option<PointerSample> {
    PROXY.with(|state| {
        let state = state.borrow();
        let pair = state.as_ref()?;
        let input = pair.view.ivars();
        let mask = input.mask.borrow();
        let pet_mask = input.pet_mask.borrow();
        let mask = pet_mask.as_ref().unwrap_or(&mask);
        if mask.width == 0 {
            return None;
        }
        let frame = pair.proxy.frame();
        let cursor = NSEvent::mouseLocation();
        let position = PointerPosition::from_bottom_left(
            (cursor.x, cursor.y),
            (frame.origin.x, frame.origin.y),
            (frame.size.width, frame.size.height),
        )?;
        let pressed = NSEvent::pressedMouseButtons() != 0;
        Some(PointerSample::new(
            position,
            mask,
            input.bubble.borrow().as_ref(),
            pressed,
        ))
    })
}

pub(super) fn route_report(window: &tauri::WebviewWindow) -> Option<serde_json::Value> {
    let mtm = MainThreadMarker::new()?;
    let native = unsafe { &*window.ns_window().ok()?.cast::<NSWindow>() };
    PROXY.with(|state| {
        let state=state.borrow(); let pair=state.as_ref()?;
        let frame=pair.proxy.frame();
        let body=NSPoint::new(frame.origin.x+frame.size.width*0.5,frame.origin.y+frame.size.height*((90.0+BOTTOM_BLEED)/WINDOW_HEIGHT));
        let corner=NSPoint::new(frame.origin.x+5.0,frame.origin.y+frame.size.height-5.0);
        let query=|point,below|NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(point,below,mtm);
        let report=serde_json::json!({
            "pose":pair.frame,"runCount":pair.view.ivars().mask.borrow().runs.len(),"rendererWindow":native.windowNumber(),"proxyWindow":pair.proxy.windowNumber(),
            "rendererParent":native.parentWindow().map(|p|p.windowNumber()),
            "bodyPoint":{"x":body.x,"y":body.y},"cornerPoint":{"x":corner.x,"y":corner.y},
            "bodyWindow":query(body,0),"cornerWindow":query(corner,0),
            "bodyBelowProxy":query(body,pair.proxy.windowNumber()),"cornerBelowProxy":query(corner,pair.proxy.windowNumber()),
            "rendererIgnoresMouseEvents":native.ignoresMouseEvents(),"proxyVisible":pair.proxy.isVisible(),"rendererVisible":native.isVisible(),
            "proxyFrame":{"x":frame.origin.x,"y":frame.origin.y,"width":frame.size.width,"height":frame.size.height},
            "rendererFrame":{"x":native.frame().origin.x,"y":native.frame().origin.y,"width":native.frame().size.width,"height":native.frame().size.height}
        });
        Some(report)
    })
}

pub(super) fn update_hit_region(
    frame: &pet_core::pet_package::FrameRect,
    mask: AlphaMask,
    pet_mask: Option<AlphaMask>,
    bubble_input: Option<BubbleInput>,
) -> tauri::Result<()> {
    let backdrops = bubble_input
        .as_ref()
        .map(BubbleInput::backdrops)
        .unwrap_or_default();
    let mask_size = (f64::from(mask.width), f64::from(mask.height));
    let (view, renderer, blurs) = PROXY
        .with(|state| {
            let mut state = state.borrow_mut();
            let pair = state.as_mut()?;
            pair.frame = Some(*frame);
            *pair.view.ivars().mask.borrow_mut() = mask;
            *pair.view.ivars().pet_mask.borrow_mut() = pet_mask;
            *pair.view.ivars().bubble.borrow_mut() = bubble_input;
            if let (Some(mtm), Some(content)) =
                (MainThreadMarker::new(), pair.renderer.contentView())
            {
                while pair.blurs.len() < backdrops.len() {
                    pair.blurs.push(create_blur_view(mtm, &content));
                }
            }
            Some((pair.view.clone(), pair.renderer.clone(), pair.blurs.clone()))
        })
        .ok_or_else(|| std::io::Error::other("桌宠代理不可用"))?;
    if !blurs.is_empty() {
        if let Some(content) = renderer.contentView() {
            let bounds = content.bounds().size;
            let sx = bounds.width / mask_size.0;
            let sy = bounds.height / mask_size.1;
            let flipped = content.isFlipped();
            for (index, blur) in blurs.iter().enumerate() {
                if let Some(backdrop) = backdrops.get(index) {
                    let x = backdrop.x * sx;
                    let w = backdrop.width * sx;
                    let h = backdrop.height * sy;
                    let y = if flipped {
                        backdrop.y * sy
                    } else {
                        bounds.height - (backdrop.y + backdrop.height) * sy
                    };
                    let radius =
                        (backdrop.radius * sx.min(sy)).clamp(0.0, (w.min(h) * 0.5).max(0.0));
                    let rect = NSRect::new(NSPoint::new(x, y), NSSize::new(w, h));
                    if blur.frame() != rect {
                        blur.setFrame(rect);
                    }
                    if let Some(layer) = blur.layer() {
                        layer.setCornerRadius(radius);
                        layer.setMasksToBounds(true);
                    }
                    if blur.isHidden() {
                        blur.setHidden(false);
                    }
                } else if !blur.isHidden() {
                    blur.setHidden(true);
                }
            }
        } else {
            for blur in &blurs {
                if !blur.isHidden() {
                    blur.setHidden(true);
                }
            }
        }
    }
    view.setNeedsDisplay(true);
    view.displayIfNeeded();
    Ok(())
}

fn area(screen: &NSScreen) -> WorkArea {
    let number = screen
        .deviceDescription()
        .objectForKey(&NSString::from_str("NSScreenNumber"))
        .and_then(|v| v.downcast::<NSNumber>().ok())
        .map(|n| n.unsignedIntValue());
    let rect = screen.visibleFrame();
    let scale = screen.backingScaleFactor();
    WorkArea {
        id: number
            .map(|v| v.to_string())
            .unwrap_or_else(|| screen.localizedName().to_string()),
        x: rect.origin.x * scale,
        y: -(rect.origin.y + rect.size.height) * scale,
        width: rect.size.width * scale,
        height: rect.size.height * scale,
        scale_factor: scale,
    }
}

pub(super) fn work_areas() -> tauri::Result<Vec<WorkArea>> {
    let mtm = MainThreadMarker::new()
        .ok_or_else(|| std::io::Error::other("查询桌面工作区必须在主线程"))?;
    Ok(NSScreen::screens(mtm)
        .iter()
        .map(|screen| area(&screen))
        .collect())
}

pub(super) fn set_window(area: &WorkArea, window: &WindowPlacement) -> tauri::Result<bool> {
    MainThreadMarker::new().ok_or_else(|| std::io::Error::other("桌宠位置必须在主线程设置"))?;
    let Some((proxy, renderer)) = PROXY.with(|s| {
        s.borrow()
            .as_ref()
            .map(|p| (p.proxy.clone(), p.renderer.clone()))
    }) else {
        return Ok(false);
    };
    let (x, y) = area.position(window);
    let size = NSSize::new(WINDOW_WIDTH * window.scale, WINDOW_HEIGHT * window.scale);
    let frame = NSRect::new(
        NSPoint::new(
            x / area.scale_factor - SIDE_BLEED * window.scale,
            -y / area.scale_factor - size.height,
        ),
        size,
    );
    if proxy.frame() != frame {
        super::macos_power::with_programmatic_move(|| {
            proxy.setFrame_display(frame, true);
        });
    }
    if renderer.frame() != frame {
        renderer.setFrame_display(frame, true);
    }
    Ok(true)
}

/// `waist` 为桌宠腰部离窗口上缘的距离，以定位框高度为单位。
pub(super) fn capture_placement(waist: f64) -> tauri::Result<Option<(WindowPlacement, WorkArea)>> {
    let mtm = MainThreadMarker::new()
        .ok_or_else(|| std::io::Error::other("查询桌面工作区必须在主线程"))?;
    let Some(proxy) = PROXY.with(|s| s.borrow().as_ref().map(|p| p.proxy.clone())) else {
        return Ok(None);
    };
    let current = proxy.frame();
    let top = current.origin.y + current.size.height;
    let scale = current.size.width / WINDOW_WIDTH;
    let (x, y) = (
        current.origin.x + current.size.width / 2.,
        top - HEIGHT * scale * waist,
    );
    let on_screen = NSScreen::screens(mtm).iter().find(|screen| {
        let frame = screen.frame();
        (frame.origin.x..frame.origin.x + frame.size.width).contains(&x)
            && (frame.origin.y..frame.origin.y + frame.size.height).contains(&y)
    });
    let Some(screen) = on_screen.or_else(|| proxy.screen()) else {
        return Ok(None);
    };
    let current_area = area(&screen);
    let placement = current_area.capture(
        (current.origin.x + SIDE_BLEED * scale) * current_area.scale_factor,
        -top * current_area.scale_factor,
        scale,
    );
    Ok(Some((placement, current_area)))
}
