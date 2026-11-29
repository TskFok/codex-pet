use crate::{
    placement::{
        DesktopContext, HEIGHT, PlacementState, WIDTH, WindowPlacement, WorkArea, clamp_placement,
        desktop_context_for,
    },
    windows::{AlphaMask, BubbleInput, PointerButtons, PointerPosition, PointerSample},
};
use std::{ffi::c_void, io, sync::Mutex};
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
    let Ok(mut state) = state.try_lock() else {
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

pub(super) fn sample_pointer(window: &tauri::WebviewWindow) -> Option<PointerSample> {
    let hwnd = window.hwnd().ok()?.0;
    let state = window.state::<Mutex<InputRegion>>();
    let state = state.try_lock().ok()?;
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
    let down = |key| unsafe { GetAsyncKeyState(key) < 0 };
    let buttons = PointerButtons {
        left: down(0x01),                              // VK_LBUTTON
        right: down(0x02),                             // VK_RBUTTON
        other: down(0x04) || down(0x05) || down(0x06), // VK_MBUTTON / VK_XBUTTON1 / VK_XBUTTON2
    };
    Some(PointerSample::new(
        position,
        mask,
        state.bubble.as_ref(),
        buttons,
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

pub(super) fn position(
    app: &tauri::AppHandle,
    saved: Option<WindowPlacement>,
) -> tauri::Result<Option<WindowPlacement>> {
    let Some(window) = app.get_webview_window("pet") else {
        return Ok(None);
    };
    let mut areas: Vec<_> = window.available_monitors()?.iter().map(area).collect();
    if let Some(primary) = window.primary_monitor()? {
        let id = area(&primary).id;
        if let Some(i) = areas.iter().position(|a| a.id == id) {
            areas.swap(0, i);
        }
    }
    let current = window.outer_position()?;
    let requested = match saved {
        Some(value) => value,
        None => {
            let Some(monitor) = window.current_monitor()? else {
                return Ok(None);
            };
            area(&monitor).capture(
                f64::from(current.x),
                f64::from(current.y),
                app.state::<PlacementState>().current().scale,
            )
        }
    };
    let fit = clamp_placement(requested, &areas);
    let Some(area) = areas
        .iter()
        .find(|a| a.usable() && Some(&a.id) == fit.monitor_id.as_ref())
    else {
        return Ok(None);
    };
    let (x, y) = area.position(&fit);
    let size = PhysicalSize::new(
        (WIDTH * fit.scale * area.scale_factor).round() as u32,
        (HEIGHT * fit.scale * area.scale_factor).round() as u32,
    );
    let min_x = area.x.ceil() as i32;
    let min_y = area.y.ceil() as i32;
    let max_x = ((area.x + area.width).floor() as i32 - size.width as i32).max(min_x);
    let max_y = ((area.y + area.height).floor() as i32 - size.height as i32).max(min_y);
    let position = PhysicalPosition::new(
        (x.round() as i32).clamp(min_x, max_x),
        (y.round() as i32).clamp(min_y, max_y),
    );
    if current != position {
        window.set_position(position)?;
    }
    if window.inner_size()? != size {
        window.set_size(size)?;
    }
    Ok(Some(fit))
}

pub(super) fn desktop_context(app: &tauri::AppHandle) -> tauri::Result<Option<DesktopContext>> {
    let Some(window) = app.get_webview_window("pet") else {
        return Ok(None);
    };
    let mut areas: Vec<_> = window.available_monitors()?.iter().map(area).collect();
    if let Some(primary) = window.primary_monitor()? {
        let id = area(&primary).id;
        if let Some(i) = areas.iter().position(|a| a.id == id) {
            areas.swap(0, i);
        }
    }
    let current = window.outer_position()?;
    let Some(monitor) = window.current_monitor()? else {
        return Ok(None);
    };
    let placement = area(&monitor).capture(
        f64::from(current.x),
        f64::from(current.y),
        app.state::<PlacementState>().current().scale,
    );
    Ok(desktop_context_for(placement, &areas))
}
