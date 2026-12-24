use crate::{
    placement::{
        FrameInWindow, HEIGHT, PlacementState, WIDTH, WINDOW_HEIGHT, WINDOW_WIDTH, WindowPlacement,
        WorkArea,
    },
    windows::{AlphaMask, BubbleInput, PointerPosition, PointerSample},
};
use parking_lot::Mutex;
use std::{ffi::c_void, io};
use tauri::{Manager, PhysicalPosition, PhysicalSize};

#[repr(C)]
#[derive(Default)]
struct Point {
    x: i32,
    y: i32,
}
#[repr(C)]
#[derive(Default)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[link(name = "user32")]
unsafe extern "system" {
    fn SetWindowPos(
        window: *mut c_void,
        insert_after: *mut c_void,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        flags: u32,
    ) -> i32;
    fn GetClientRect(window: *mut c_void, rect: *mut Rect) -> i32;
    fn GetWindowRect(window: *mut c_void, rect: *mut Rect) -> i32;
    fn ClientToScreen(window: *mut c_void, point: *mut Point) -> i32;
    fn GetCursorPos(point: *mut Point) -> i32;
    fn GetDpiForWindow(window: *mut c_void) -> u32;
    fn GetAsyncKeyState(key: i32) -> i16;
    fn SetWindowRgn(window: *mut c_void, region: *mut c_void, redraw: i32) -> i32;
}
#[link(name = "gdi32")]
unsafe extern "system" {
    fn ExtCreateRegion(transform: *const c_void, bytes: u32, data: *const i32) -> *mut c_void;
    fn CreateRectRgn(left: i32, top: i32, right: i32, bottom: i32) -> *mut c_void;
    fn DeleteObject(object: *mut c_void) -> i32;
}

/// 首显和托盘恢复都保持前台 HWND，并保留当前层顺序、尺寸与位置。
pub(super) fn set_visible(window: &tauri::WebviewWindow, visible: bool) -> tauri::Result<()> {
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SWP_HIDEWINDOW: u32 = 0x0080;
    let flags = SWP_NOSIZE
        | SWP_NOMOVE
        | SWP_NOZORDER
        | SWP_NOACTIVATE
        | if visible {
            SWP_SHOWWINDOW
        } else {
            SWP_HIDEWINDOW
        };
    // SAFETY: 由 Tauri 持有的 HWND，有 NOZORDER/NOMOVE/NOSIZE 时其余参数均被忽略。
    if unsafe { SetWindowPos(window.hwnd()?.0, std::ptr::null_mut(), 0, 0, 0, 0, flags) } == 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}

#[derive(Default)]
struct InputRegion {
    mask: AlphaMask,
    pet_mask: Option<AlphaMask>,
    bubble: Option<BubbleInput>,
    geometry: Option<(i32, i32, i32, i32)>,
}

fn refresh_region(window: &tauri::WebviewWindow, input: Option<InputRegion>) -> tauri::Result<()> {
    let handle = window.hwnd()?.0;
    let state = window.state::<Mutex<InputRegion>>();
    // SetWindowRgn 会同步产生新的 Resized，忽略此递归通知。
    let Some(mut state) = state.try_lock() else {
        if input.is_some() {
            return Err(io::Error::other("桌宠区域正在更新").into());
        }
        return Ok(());
    };
    let mut client = Rect::default();
    let mut outer = Rect::default();
    let mut origin = Point::default();
    // SAFETY: HWND 由当前窗口持有，Win32 输出指向有效栈内存。
    unsafe {
        if GetClientRect(handle, &mut client) == 0
            || GetWindowRect(handle, &mut outer) == 0
            || ClientToScreen(handle, &mut origin) == 0
        {
            return Err(io::Error::last_os_error().into());
        }
    }
    let w = client.right - client.left;
    let h = client.bottom - client.top;
    let dx = origin.x - outer.left;
    let dy = origin.y - outer.top;
    let geometry = (w, h, dx, dy);
    if input.is_none() && state.geometry == Some(geometry) {
        return Ok(());
    }
    let shape = &input.as_ref().unwrap_or(&state).mask;
    let data = shape.region_data(w, h, (dx, dy));
    let region = if data.len() == 8 {
        unsafe { CreateRectRgn(0, 0, 0, 0) }
    } else {
        // SAFETY: 数据连续且 4 字节对齐，长度与头部矩形数匹配。
        unsafe { ExtCreateRegion(std::ptr::null(), data.len() as u32 * 4, data.as_ptr()) }
    };
    if region.is_null() {
        return Err(io::Error::last_os_error().into());
    }
    if unsafe { SetWindowRgn(handle, region, 1) } == 0 {
        let error = io::Error::last_os_error();
        unsafe {
            DeleteObject(region);
        }
        return Err(error.into());
    }
    // 成功后由 Window Manager 持有 HRGN。
    if let Some(input) = input {
        *state = input;
    }
    state.geometry = Some(geometry);
    Ok(())
}

pub(super) fn update_hit_region(
    window: &tauri::WebviewWindow,
    mask: AlphaMask,
    pet_mask: Option<AlphaMask>,
    bubble: Option<BubbleInput>,
) -> tauri::Result<()> {
    refresh_region(
        window,
        Some(InputRegion {
            mask,
            pet_mask,
            bubble,
            geometry: None,
        }),
    )
}

/// 左键是否按下。GetAsyncKeyState 读的是物理按键，左右键互换时主键是右键，因此两者都看。
pub(super) fn button_down() -> bool {
    [0x01, 0x02]
        .into_iter()
        .any(|key| unsafe { GetAsyncKeyState(key) < 0 })
}

pub(super) fn sample_pointer(window: &tauri::WebviewWindow) -> Option<PointerSample> {
    let hwnd = window.hwnd().ok()?.0;
    let state = window.state::<Mutex<InputRegion>>();
    let state = state.try_lock()?;
    let mask = state.pet_mask.as_ref().unwrap_or(&state.mask);
    if mask.width == 0 {
        return None;
    }
    let mut cursor = Point::default();
    let mut origin = Point::default();
    let mut client = Rect::default();
    // SAFETY: 主线程借用有效的 HWND，输出参数指向已初始化的栈内存。
    let dpi = unsafe {
        if GetCursorPos(&mut cursor) == 0
            || GetClientRect(hwnd, &mut client) == 0
            || ClientToScreen(hwnd, &mut origin) == 0
        {
            return None;
        }
        GetDpiForWindow(hwnd)
    };
    let position = PointerPosition::new(
        (
            f64::from(cursor.x) - f64::from(origin.x),
            f64::from(cursor.y) - f64::from(origin.y),
        ),
        (
            f64::from(client.right - client.left),
            f64::from(client.bottom - client.top),
        ),
        f64::from(dpi) / 96.0,
    )?;
    // 只使用当前按下状态的高位，低位可能已被其它进程读取。
    // VK_LBUTTON、VK_RBUTTON、VK_MBUTTON、VK_XBUTTON1、VK_XBUTTON2。
    let pressed = [0x01, 0x02, 0x04, 0x05, 0x06]
        .into_iter()
        .any(|key| unsafe { GetAsyncKeyState(key) < 0 });
    Some(PointerSample::new(
        position,
        mask,
        state.bubble.as_ref(),
        pressed,
    ))
}

pub(super) fn install_input(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.manage(Mutex::new(InputRegion::default()));
    refresh_region(window, None)?;
    let target = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
        ) && let Err(error) = refresh_region(&target, None)
        {
            eprintln!("桌宠区域更新失败：{error}");
        }
    });
    Ok(())
}

fn area(monitor: &tauri::Monitor) -> WorkArea {
    let work = monitor.work_area();
    let id = monitor
        .name()
        .cloned()
        .unwrap_or_else(|| format!("{},{}", monitor.position().x, monitor.position().y));
    WorkArea {
        id,
        x: f64::from(work.position.x),
        y: f64::from(work.position.y),
        width: f64::from(work.size.width),
        height: f64::from(work.size.height),
        scale_factor: monitor.scale_factor(),
    }
}

pub(super) fn work_areas(app: &tauri::AppHandle) -> tauri::Result<Vec<WorkArea>> {
    let Some(window) = app.get_webview_window("pet") else {
        return Ok(Vec::new());
    };
    let mut areas: Vec<_> = window.available_monitors()?.iter().map(area).collect();
    if let Some(primary) = window.primary_monitor()? {
        let id = area(&primary).id;
        if let Some(i) = areas.iter().position(|a| a.id == id) {
            areas.swap(0, i);
        }
    }
    Ok(areas)
}

pub(super) fn set_window(
    app: &tauri::AppHandle,
    area: &WorkArea,
    target: &WindowPlacement,
    settled: bool,
) -> tauri::Result<bool> {
    let Some(window) = app.get_webview_window("pet") else {
        return Ok(false);
    };
    let (x, y) = area.position(target);
    let pixels = |logical: f64| (logical * target.scale * area.scale_factor).round() as u32;
    let size = PhysicalSize::new(pixels(WINDOW_WIDTH), pixels(WINDOW_HEIGHT));
    let (mut x, mut y) = (x.round() as i32, y.round() as i32);
    if settled {
        let min_x = area.x.ceil() as i32;
        let min_y = area.y.ceil() as i32;
        // 只要求定位框留在工作区内，四周的透明边可以越过。
        let max_x = ((area.x + area.width).floor() as i32 - pixels(WIDTH) as i32).max(min_x);
        let max_y = ((area.y + area.height).floor() as i32 - pixels(HEIGHT) as i32).max(min_y);
        (x, y) = (x.clamp(min_x, max_x), y.clamp(min_y, max_y));
    }
    let frame = FrameInWindow::of(f64::from(size.width), f64::from(size.height));
    let position = PhysicalPosition::new(x - frame.left.round() as i32, y);
    if window.outer_position()? != position {
        window.set_position(position)?;
    }
    if window.inner_size()? != size {
        window.set_size(size)?;
    }
    Ok(true)
}

/// `waist` 为桌宠腰部离窗口上缘的距离，以定位框高度为单位。
pub(super) fn capture_placement(
    app: &tauri::AppHandle,
    waist: f64,
) -> tauri::Result<Option<(WindowPlacement, WorkArea)>> {
    let Some(window) = app.get_webview_window("pet") else {
        return Ok(None);
    };
    let current = window.outer_position()?;
    let size = window.outer_size()?;
    let x = f64::from(current.x) + f64::from(size.width) / 2.;
    let frame = FrameInWindow::of(f64::from(size.width), f64::from(size.height));
    let y = f64::from(current.y) + frame.height * waist;
    let on_screen = window.available_monitors()?.into_iter().find(|monitor| {
        let (origin, size) = (monitor.position(), monitor.size());
        (f64::from(origin.x)..f64::from(origin.x) + f64::from(size.width)).contains(&x)
            && (f64::from(origin.y)..f64::from(origin.y) + f64::from(size.height)).contains(&y)
    });
    let monitor = match on_screen {
        Some(monitor) => Some(monitor),
        None => window.current_monitor()?,
    };
    let Some(monitor) = monitor else {
        return Ok(None);
    };
    let area = area(&monitor);
    let placement = area.capture(
        f64::from(current.x) + frame.left.round(),
        f64::from(current.y),
        app.state::<PlacementState>().current().scale,
    );
    Ok(Some((placement, area)))
}

/// 鼠标在窗口中的纵向位置，以窗口高度为单位，跨 DPI 移动时不变。
pub(super) fn grab_position(app: &tauri::AppHandle) -> Option<f64> {
    let (cursor, window) = cursor_and_window(app)?;
    let height = f64::from(window.bottom - window.top);
    (height > 0.).then(|| (f64::from(cursor.y) - f64::from(window.top)) / height)
}

/// 系统松手时可能把越过屏幕上缘的窗口拉回来，此时按鼠标位置补回这段距离（以定位框高度为单位）。
pub(super) fn drag_overshoot(app: &tauri::AppHandle, grab: f64) -> Option<f64> {
    let (cursor, window) = cursor_and_window(app)?;
    let height = f64::from(window.bottom - window.top);
    let work = area(
        &app.get_webview_window("pet")?
            .current_monitor()
            .ok()
            .flatten()?,
    );
    let distance = crate::placement::drag_overshoot(
        (f64::from(cursor.y) - grab * height - work.y) / work.scale_factor,
        (f64::from(window.top) - work.y) / work.scale_factor,
    );
    let frame = FrameInWindow::of(f64::from(window.right - window.left), height);
    (height > 0.).then_some(distance * work.scale_factor / frame.height)
}

fn cursor_and_window(app: &tauri::AppHandle) -> Option<(Point, Rect)> {
    let hwnd = app.get_webview_window("pet")?.hwnd().ok()?.0;
    let mut cursor = Point::default();
    let mut window = Rect::default();
    // SAFETY: HWND 由当前窗口持有，输出参数指向已初始化的栈内存。
    let ok = unsafe { GetCursorPos(&mut cursor) != 0 && GetWindowRect(hwnd, &mut window) != 0 };
    ok.then_some((cursor, window))
}
