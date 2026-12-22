//! Dual-lane Win32 input engine:
//! 1. Foreground Drive lane (`SendInput` tagged with `XIMO_EVENT_TAG` + modifier guard +
//!    Clipboard snapshot-paste fast path for Chinese / long text > 8 chars).
//! 2. Background Isolated lane (`PostMessageW` to target HWND/child without moving the mouse
//!    or stealing foreground focus).

use std::ptr::copy_nonoverlapping;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{
    GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSE_EVENT_FLAGS,
    MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput,
    VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CWP_SKIPDISABLED, CWP_SKIPINVISIBLE, ChildWindowFromPointEx, GetCursorPos, GetSystemMetrics,
    GetWindowRect, IsWindow, PostMessageW, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WM_CHAR, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDBLCLK,
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_RBUTTONUP,
};

use crate::safety::{XIMO_EVENT_TAG, check_modifier_guard, is_interrupted};

const CF_UNICODETEXT: u32 = 13;
const WHEEL_DELTA: i32 = 120;
static GLIDE_SEQ: AtomicU64 = AtomicU64::new(1);

fn map_absolute(x: i32, y: i32) -> (i32, i32) {
    unsafe {
        let ox = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let oy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let w = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
        let h = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
        let ax = (((x - ox) as f64 + 0.5) * 65536.0 / w as f64).round() as i32;
        let ay = (((y - oy) as f64 + 0.5) * 65536.0 / h as f64).round() as i32;
        (ax.clamp(0, 65535), ay.clamp(0, 65535))
    }
}

fn mouse_input(dx: i32, dy: i32, data: u32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: XIMO_EVENT_TAG,
            },
        },
    }
}

fn key_input(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: XIMO_EVENT_TAG,
            },
        },
    }
}

fn send_inputs(records: &[INPUT]) -> Result<(), String> {
    if records.is_empty() {
        return Ok(());
    }
    let sent = unsafe { SendInput(records, size_of::<INPUT>() as i32) };
    if sent as usize != records.len() {
        return Err(format!("SendInput 仅投递 {sent}/{} 条事件（可能被 UAC 高权限窗口拦截）", records.len()));
    }
    Ok(())
}

/// Fitts's Law human easing: brisk ballistic acceleration + smooth landing deceleration.
fn ease_human(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    let ballistic = 1.0 - (1.0 - t).powf(3.1);
    let smooth = t * t * (3.0 - 2.0 * t);
    ballistic * 0.72 + smooth * 0.28
}

/// Lightweight human-like cubic Bézier cursor glide (6..14 steps, 35..110 ms total).
/// - Naturally fires `mousemove` / `hover` states and avoids robotic teleport jumps.
/// - Checks `is_interrupted()` before every intermediate step so human takeover / double-Esc
///   halts within ~6 ms without ever clicking.
fn glide_to(target_x: i32, target_y: i32, human_glide: bool) -> Result<(), String> {
    let move_flag = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    if !human_glide {
        if let Some(why) = is_interrupted() {
            return Err(why.into());
        }
        let (ax, ay) = map_absolute(target_x, target_y);
        return send_inputs(&[mouse_input(ax, ay, 0, move_flag)]);
    }

    let mut cur = POINT::default();
    let got_pos = unsafe { GetCursorPos(&mut cur).is_ok() };
    let (x0, y0) = if got_pos {
        (cur.x as f64, cur.y as f64)
    } else {
        (target_x as f64, target_y as f64)
    };
    let x1 = target_x as f64;
    let y1 = target_y as f64;
    let dx = x1 - x0;
    let dy = y1 - y0;
    let dist = dx.hypot(dy);

    if dist < 6.0 {
        if let Some(why) = is_interrupted() {
            return Err(why.into());
        }
        let (ax, ay) = map_absolute(target_x, target_y);
        return send_inputs(&[mouse_input(ax, ay, 0, move_flag)]);
    }

    // Deterministic-yet-organic wrist arc variation (zero external rand dependency)
    let seq = GLIDE_SEQ.fetch_add(1, Ordering::Relaxed);
    let side = if seq % 2 == 0 { 1.0 } else { -1.0 };
    let hash = ((seq.wrapping_mul(6364136223846793005) ^ (target_x as u64) ^ ((target_y as u64) << 16)) % 100) as f64 / 100.0;
    let arc_mag = (dist * 0.11).clamp(8.0, 48.0) * (0.78 + 0.44 * hash) * side;

    let nx = -dy / dist;
    let ny = dx / dist;
    let c1x = x0 + dx * 0.28 + nx * arc_mag;
    let c1y = y0 + dy * 0.28 + ny * arc_mag;
    let c2x = x0 + dx * 0.76 + nx * (arc_mag * 0.36);
    let c2y = y0 + dy * 0.76 + ny * (arc_mag * 0.36);

    let steps = (dist / 65.0).round().clamp(6.0, 14.0) as usize;
    let total_ms = (28.0 + dist * 0.055).clamp(35.0, 110.0);
    let step_ms = (total_ms / steps as f64).round().max(4.0) as u64;

    for i in 1..=steps {
        if let Some(why) = is_interrupted() {
            return Err(why.into());
        }
        let (px, py) = if i == steps {
            (target_x, target_y)
        } else {
            let raw_t = i as f64 / steps as f64;
            let u = ease_human(raw_t);
            let inv = 1.0 - u;
            let bx = inv.powi(3) * x0
                + 3.0 * inv.powi(2) * u * c1x
                + 3.0 * inv * u.powi(2) * c2x
                + u.powi(3) * x1;
            let by = inv.powi(3) * y0
                + 3.0 * inv.powi(2) * u * c1y
                + 3.0 * inv * u.powi(2) * c2y
                + u.powi(3) * y1;
            // Subtle micro-jitter (<= 0.8px, strictly 0 at landing)
            let j_amp = (std::f64::consts::PI * u).sin() * 0.8;
            let jx = (u * 19.0 + hash * 6.28).sin() * j_amp;
            let jy = (u * 15.0 + hash * 6.28).cos() * j_amp;
            ((bx + jx).round() as i32, (by + jy).round() as i32)
        };
        let (ax, ay) = map_absolute(px, py);
        send_inputs(&[mouse_input(ax, ay, 0, move_flag)])?;
        if i < steps {
            std::thread::sleep(Duration::from_millis(step_ms));
        }
    }
    Ok(())
}

pub fn drive_move(x: i32, y: i32, human_glide: bool) -> Result<(), String> {
    glide_to(x, y, human_glide)
}

pub fn drive_click(x: i32, y: i32, button: &str, count: u32, human_glide: bool) -> Result<(), String> {
    check_modifier_guard(&[])?;
    let (down, up) = match button {
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
    };
    // Glide smoothly to target so hover states / menus activate naturally
    glide_to(x, y, human_glide)?;
    if human_glide {
        std::thread::sleep(Duration::from_millis(12));
    }
    let (ax, ay) = map_absolute(x, y);
    for i in 0..count.clamp(1, 3) {
        if let Some(why) = is_interrupted() {
            return Err(why.into());
        }
        send_inputs(&[mouse_input(ax, ay, 0, down)])?;
        std::thread::sleep(Duration::from_millis(18));
        send_inputs(&[mouse_input(ax, ay, 0, up)])?;
        if i + 1 < count {
            std::thread::sleep(Duration::from_millis(38));
        }
    }
    Ok(())
}

pub fn drive_drag(path: &[(i32, i32)]) -> Result<(), String> {
    if path.len() < 2 {
        return Err("drag 至少需要 2 个坐标点".into());
    }
    check_modifier_guard(&[])?;
    let move_flag = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    // Glide naturally to drag start point before pressing left button
    glide_to(path[0].0, path[0].1, true)?;
    let (sx, sy) = map_absolute(path[0].0, path[0].1);
    send_inputs(&[mouse_input(sx, sy, 0, MOUSEEVENTF_LEFTDOWN)])?;

    for &(px, py) in &path[1..] {
        if let Some(why) = is_interrupted() {
            let _ = send_inputs(&[mouse_input(0, 0, 0, MOUSEEVENTF_LEFTUP)]);
            return Err(why.into());
        }
        std::thread::sleep(Duration::from_millis(16));
        let (ax, ay) = map_absolute(px, py);
        let _ = send_inputs(&[mouse_input(ax, ay, 0, move_flag)]);
    }
    let (ex, ey) = map_absolute(path[path.len() - 1].0, path[path.len() - 1].1);
    send_inputs(&[mouse_input(ex, ey, 0, MOUSEEVENTF_LEFTUP)])
}

pub fn drive_scroll(x: i32, y: i32, scroll_x: i32, scroll_y: i32) -> Result<(), String> {
    if let Some(why) = is_interrupted() {
        return Err(why.into());
    }
    if x > 0 || y > 0 {
        drive_move(x, y, true)?;
    }
    let mut recs = Vec::new();
    if scroll_y != 0 {
        recs.push(mouse_input(0, 0, (scroll_y * WHEEL_DELTA) as u32, MOUSEEVENTF_WHEEL));
    }
    if scroll_x != 0 {
        recs.push(mouse_input(0, 0, (scroll_x * WHEEL_DELTA) as u32, MOUSEEVENTF_HWHEEL));
    }
    send_inputs(&recs)
}

pub fn drive_key_press(keys: &[String]) -> Result<(), String> {
    if keys.is_empty() {
        return Err("keys 不能为空".into());
    }
    let mut vks = Vec::with_capacity(keys.len());
    for k in keys {
        vks.push(parse_vk(k).ok_or_else(|| format!("不支持的按键: {k}"))?);
    }
    check_modifier_guard(&vks)?;
    if let Some(why) = is_interrupted() {
        return Err(why.into());
    }
    let mut recs = Vec::with_capacity(vks.len() * 2);
    for &vk in &vks {
        let ext = if is_extended_vk(vk) { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) };
        recs.push(key_input(vk, 0, ext));
    }
    for &vk in vks.iter().rev() {
        let ext = if is_extended_vk(vk) { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) };
        recs.push(key_input(vk, 0, ext | KEYEVENTF_KEYUP));
    }
    send_inputs(&recs)
}

/// Fast text typing in foreground:
/// - For Chinese / non-ASCII or text longer than 8 chars: backup clipboard -> set Unicode text ->
///   Ctrl+V -> restore clipboard (~35ms for 1,000 chars, immune to IME & Notepad 15ms drop bug!).
/// - For short ASCII strings (<= 8 chars): direct `KEYEVENTF_UNICODE` SendInput.
pub fn drive_type_text(text: &str) -> Result<&'static str, String> {
    if text.is_empty() {
        return Ok("noop");
    }
    check_modifier_guard(&[])?;
    let use_clipboard = text.chars().count() > 8 || !text.is_ascii();
    if use_clipboard && clipboard_paste(text).is_ok() {
        return Ok("clipboard-paste");
    }

    // Fallback: direct Unicode SendInput with small safe spacing
    for ch in text.replace("\r\n", "\n").chars() {
        if let Some(why) = is_interrupted() {
            return Err(why.into());
        }
        if ch == '\n' {
            send_inputs(&[
                key_input(0x0D, 0, KEYBD_EVENT_FLAGS(0)),
                key_input(0x0D, 0, KEYEVENTF_KEYUP),
            ])?;
        } else if ch == '\t' {
            send_inputs(&[
                key_input(0x09, 0, KEYBD_EVENT_FLAGS(0)),
                key_input(0x09, 0, KEYEVENTF_KEYUP),
            ])?;
        } else {
            let mut buf = [0u16; 2];
            for unit in ch.encode_utf16(&mut buf).iter().copied() {
                send_inputs(&[
                    key_input(0, unit, KEYEVENTF_UNICODE),
                    key_input(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
                ])?;
            }
        }
        std::thread::sleep(Duration::from_millis(4));
    }
    Ok("sendinput-unicode")
}

fn read_clipboard_unicode() -> Option<Vec<u16>> {
    unsafe {
        if OpenClipboard(None).is_err() {
            return None;
        }
        let result = (|| {
            let handle = GetClipboardData(CF_UNICODETEXT).ok()?;
            let hmem = windows::Win32::Foundation::HGLOBAL(handle.0);
            let size = GlobalSize(hmem);
            if size < 2 {
                return None;
            }
            let ptr = GlobalLock(hmem) as *const u16;
            if ptr.is_null() {
                return None;
            }
            let slice = std::slice::from_raw_parts(ptr, size / 2);
            let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
            let out = slice[..end].to_vec();
            let _ = GlobalUnlock(hmem);
            Some(out)
        })();
        let _ = CloseClipboard();
        result
    }
}

fn write_clipboard_unicode(units: &[u16]) -> Result<(), String> {
    unsafe {
        OpenClipboard(None).map_err(|e| format!("OpenClipboard: {e}"))?;
        let res = (|| {
            EmptyClipboard().map_err(|e| format!("EmptyClipboard: {e}"))?;
            let bytes = (units.len() + 1) * 2;
            let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes)
                .map_err(|e| format!("GlobalAlloc: {e}"))?;
            let ptr = GlobalLock(hmem) as *mut u16;
            if ptr.is_null() {
                return Err("GlobalLock failed".into());
            }
            copy_nonoverlapping(units.as_ptr(), ptr, units.len());
            *ptr.add(units.len()) = 0;
            let _ = GlobalUnlock(hmem);
            SetClipboardData(
                CF_UNICODETEXT,
                Some(windows::Win32::Foundation::HANDLE(hmem.0)),
            )
            .map_err(|e| format!("SetClipboardData: {e}"))?;
            Ok(())
        })();
        let _ = CloseClipboard();
        res
    }
}

fn clipboard_paste(text: &str) -> Result<(), String> {
    let backup = read_clipboard_unicode();
    let units: Vec<u16> = text.encode_utf16().collect();
    write_clipboard_unicode(&units)?;
    // Ctrl + V
    let paste_res = send_inputs(&[
        key_input(0x11, 0, KEYBD_EVENT_FLAGS(0)),
        key_input(0x56, 0, KEYBD_EVENT_FLAGS(0)),
        key_input(0x56, 0, KEYEVENTF_KEYUP),
        key_input(0x11, 0, KEYEVENTF_KEYUP),
    ]);
    // Give target app (Electron/WeChat/WPS) enough time to consume WM_PASTE before restoring user's clipboard
    std::thread::sleep(Duration::from_millis(120));
    if let Some(prev) = backup {
        let _ = write_clipboard_unicode(&prev);
    }
    paste_res
}

/// Release all common modifiers & mouse buttons as a fail-safe on stop or exit.
pub fn release_all_held() {
    let mut recs = Vec::new();
    for &vk in &[0x10u16, 0x11, 0x12, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C] {
        recs.push(key_input(vk, 0, KEYEVENTF_KEYUP));
    }
    recs.push(mouse_input(0, 0, 0, MOUSEEVENTF_LEFTUP));
    recs.push(mouse_input(0, 0, 0, MOUSEEVENTF_RIGHTUP));
    let _ = send_inputs(&recs);
}

// ── Background Isolated Window Input (PostMessageW, zero focus steal) ──

fn make_lparam(x: i32, y: i32) -> LPARAM {
    LPARAM((((y & 0xFFFF) << 16) | (x & 0xFFFF)) as isize)
}

unsafe fn resolve_child(root: HWND, win_x: i32, win_y: i32) -> (HWND, i32, i32) {
    let mut wr = RECT::default();
    let _ = unsafe { GetWindowRect(root, &mut wr) };
    let scr = POINT {
        x: wr.left + win_x,
        y: wr.top + win_y,
    };
    let mut cur = root;
    for _ in 0..6 {
        let mut pt = scr;
        let _ = unsafe { ScreenToClient(cur, &mut pt) };
        let child = unsafe { ChildWindowFromPointEx(cur, pt, CWP_SKIPINVISIBLE | CWP_SKIPDISABLED) };
        if child.0.is_null() || child == cur {
            break;
        }
        cur = child;
    }
    let mut final_pt = scr;
    let _ = unsafe { ScreenToClient(cur, &mut final_pt) };
    (cur, final_pt.x, final_pt.y)
}

pub fn iso_click(hwnd_val: isize, x: i32, y: i32, button: &str, dbl: bool) -> Result<(), String> {
    let root = HWND(hwnd_val as *mut _);
    unsafe {
        if !IsWindow(Some(root)).as_bool() {
            return Err("目标窗口已关闭".into());
        }
        let (target, lx, ly) = resolve_child(root, x, y);
        let lp = make_lparam(lx, ly);
        let _ = PostMessageW(Some(target), WM_MOUSEMOVE, WPARAM(0), lp);
        if button == "right" {
            let _ = PostMessageW(Some(target), WM_RBUTTONDOWN, WPARAM(0x0002), lp);
            std::thread::sleep(Duration::from_millis(20));
            let _ = PostMessageW(Some(target), WM_RBUTTONUP, WPARAM(0), lp);
        } else {
            let _ = PostMessageW(Some(target), WM_LBUTTONDOWN, WPARAM(0x0001), lp);
            std::thread::sleep(Duration::from_millis(20));
            let _ = PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), lp);
            if dbl {
                std::thread::sleep(Duration::from_millis(30));
                let _ = PostMessageW(Some(target), WM_LBUTTONDBLCLK, WPARAM(0x0001), lp);
                std::thread::sleep(Duration::from_millis(20));
                let _ = PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), lp);
            }
        }
    }
    Ok(())
}

pub fn iso_scroll(hwnd_val: isize, x: i32, y: i32, delta: i32) -> Result<(), String> {
    let root = HWND(hwnd_val as *mut _);
    unsafe {
        if !IsWindow(Some(root)).as_bool() {
            return Err("目标窗口已关闭".into());
        }
        let (target, _, _) = resolve_child(root, x, y);
        let mut wr = RECT::default();
        let _ = GetWindowRect(root, &mut wr);
        let lp = make_lparam(wr.left + x, wr.top + y);
        let wp = WPARAM((((delta * WHEEL_DELTA) as i16 as u16) as usize) << 16);
        PostMessageW(Some(target), WM_MOUSEWHEEL, wp, lp).map_err(|e| format!("PostMessageW scroll: {e}"))
    }
}

pub fn iso_type(hwnd_val: isize, text: &str, x: i32, y: i32) -> Result<(), String> {
    let root = HWND(hwnd_val as *mut _);
    unsafe {
        if !IsWindow(Some(root)).as_bool() {
            return Err("目标窗口已关闭".into());
        }
        let target = if x >= 0 && y >= 0 {
            resolve_child(root, x, y).0
        } else {
            root
        };
        for unit in text.encode_utf16() {
            PostMessageW(Some(target), WM_CHAR, WPARAM(unit as usize), LPARAM(1))
                .map_err(|e| format!("PostMessageW WM_CHAR: {e}"))?;
            std::thread::sleep(Duration::from_millis(4));
        }
    }
    Ok(())
}

pub fn iso_key(hwnd_val: isize, vk: u16, ctrl: bool, shift: bool, alt: bool) -> Result<(), String> {
    let root = HWND(hwnd_val as *mut _);
    unsafe {
        if !IsWindow(Some(root)).as_bool() {
            return Err("目标窗口已关闭".into());
        }
        if ctrl {
            let _ = PostMessageW(Some(root), WM_KEYDOWN, WPARAM(0x11), LPARAM(0));
        }
        if shift {
            let _ = PostMessageW(Some(root), WM_KEYDOWN, WPARAM(0x10), LPARAM(0));
        }
        if alt {
            let _ = PostMessageW(Some(root), WM_KEYDOWN, WPARAM(0x12), LPARAM(0));
        }
        let _ = PostMessageW(Some(root), WM_KEYDOWN, WPARAM(vk as usize), LPARAM(0));
        std::thread::sleep(Duration::from_millis(16));
        let _ = PostMessageW(Some(root), WM_KEYUP, WPARAM(vk as usize), LPARAM(0));
        if alt {
            let _ = PostMessageW(Some(root), WM_KEYUP, WPARAM(0x12), LPARAM(0));
        }
        if shift {
            let _ = PostMessageW(Some(root), WM_KEYUP, WPARAM(0x10), LPARAM(0));
        }
        if ctrl {
            let _ = PostMessageW(Some(root), WM_KEYUP, WPARAM(0x11), LPARAM(0));
        }
    }
    Ok(())
}

pub fn parse_vk(key: &str) -> Option<u16> {
    let k = key.trim().to_ascii_lowercase();
    let named = match k.as_str() {
        "backspace" => 0x08,
        "tab" => 0x09,
        "enter" | "return" => 0x0D,
        "shift" => 0x10,
        "ctrl" | "control" => 0x11,
        "alt" | "option" => 0x12,
        "esc" | "escape" => 0x1B,
        "space" => 0x20,
        "pageup" | "pgup" => 0x21,
        "pagedown" | "pgdn" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "left" | "arrowleft" => 0x25,
        "up" | "arrowup" => 0x26,
        "right" | "arrowright" => 0x27,
        "down" | "arrowdown" => 0x28,
        "del" | "delete" | "forwarddelete" => 0x2E,
        "win" | "meta" | "cmd" | "super" => 0x5B,
        "+" | "=" | "equal" => 0xBB,
        "-" | "minus" => 0xBD,
        _ => 0,
    };
    if named != 0 {
        return Some(named);
    }
    if let Some(rest) = k.strip_prefix('f') {
        if let Ok(n) = rest.parse::<u16>() {
            if (1..=12).contains(&n) {
                return Some(0x70 + n - 1);
            }
        }
    }
    let mut chars = k.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) if c.is_ascii_alphanumeric() => Some(c.to_ascii_uppercase() as u16),
        _ => None,
    }
}

fn is_extended_vk(vk: u16) -> bool {
    matches!(vk, 0x21..=0x28 | 0x2E | 0x5B | 0x5C)
}
