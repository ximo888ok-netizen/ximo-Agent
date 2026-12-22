//! Window discovery and isolated parking (`background-zorder` / `offscreen-park`).

use serde::Serialize;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetForegroundWindow, GetSystemMetrics, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, HWND_BOTTOM, HWND_TOP, IsIconic, IsWindow, IsWindowVisible,
    SM_CXVIRTUALSCREEN, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    SetWindowPos, ShowWindowAsync,
};
use windows::core::{BOOL, PWSTR};

#[derive(Debug, Clone, Serialize)]
pub struct WindowCandidate {
    pub hwnd: String,
    pub pid: u32,
    #[serde(rename = "appName")]
    pub app_name: String,
    pub title: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(rename = "isMinimized")]
    pub is_minimized: bool,
    #[serde(rename = "isFocused")]
    pub is_focused: bool,
}

#[derive(Debug, Serialize)]
pub struct AttachResult {
    pub ok: bool,
    #[serde(rename = "origX")]
    pub orig_x: i32,
    #[serde(rename = "origY")]
    pub orig_y: i32,
    #[serde(rename = "origW")]
    pub orig_w: i32,
    #[serde(rename = "origH")]
    pub orig_h: i32,
    pub width: i32,
    pub height: i32,
}

fn process_name(pid: u32) -> String {
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return String::new();
        };
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(handle);
        if !ok {
            return String::new();
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        std::path::Path::new(&full)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string()
    }
}

pub fn list_windows() -> Vec<WindowCandidate> {
    struct Ctx {
        fg: HWND,
        out: Vec<WindowCandidate>,
    }

    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = unsafe { &mut *(lparam.0 as *mut Ctx) };
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() {
                return BOOL(1);
            }
            let mut title_buf = [0u16; 256];
            let len = GetWindowTextW(hwnd, &mut title_buf);
            if len <= 0 {
                return BOOL(1);
            }
            let title = String::from_utf16_lossy(&title_buf[..len as usize]).trim().to_string();
            let title_low = title.to_ascii_lowercase();
            if title.is_empty()
                || title_low.contains("ximoagent")
                || matches!(
                    title_low.as_str(),
                    "program manager"
                        | "nvidia geforce overlay"
                        | "windows input experience"
                        | "default ime"
                        | "msctfime ui"
                )
            {
                return BOOL(1);
            }
            let mut cls_buf = [0u16; 128];
            let cls_len = GetClassNameW(hwnd, &mut cls_buf);
            if cls_len > 0 {
                let cls = String::from_utf16_lossy(&cls_buf[..cls_len as usize]).to_ascii_lowercase();
                if matches!(
                    cls.as_str(),
                    "progman" | "workerw" | "shell_traywnd" | "shell_secondarytraywnd" | "cef-osc-widget" | "windows.ui.core.corewindow"
                ) {
                    return BOOL(1);
                }
            }
            let is_min = IsIconic(hwnd).as_bool();
            let mut r = RECT::default();
            if GetWindowRect(hwnd, &mut r).is_err() {
                return BOOL(1);
            }
            let w = r.right - r.left;
            let h = r.bottom - r.top;
            // 保留最小化的真实桌面软件窗口（最小化时 GetWindowRect 高度仅 ~28px）
            if !is_min && (w < 80 || h < 60) {
                return BOOL(1);
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            let app_name = process_name(pid);
            let app_low = app_name.to_ascii_lowercase();
            if matches!(
                app_low.as_str(),
                "textinputhost"
                    | "searchhost"
                    | "startmenuexperiencehost"
                    | "shellexperiencehost"
                    | "lockapp"
                    | "nvidia overlay"
            ) {
                return BOOL(1);
            }
            ctx.out.push(WindowCandidate {
                hwnd: (hwnd.0 as isize).to_string(),
                pid,
                app_name,
                title,
                x: r.left,
                y: r.top,
                width: if is_min { 1280 } else { w },
                height: if is_min { 800 } else { h },
                is_minimized: is_min,
                is_focused: hwnd == ctx.fg,
            });
        }
        BOOL(1)
    }

    let mut ctx = Ctx {
        fg: unsafe { GetForegroundWindow() },
        out: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.out
}

pub fn attach_window(hwnd_val: isize, mode: &str) -> Result<AttachResult, String> {
    let hwnd = HWND(hwnd_val as *mut _);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Err("目标窗口已关闭".into());
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindowAsync(hwnd, SW_SHOWNOACTIVATE);
            std::thread::sleep(std::time::Duration::from_millis(140));
        }
        let mut orig = RECT::default();
        GetWindowRect(hwnd, &mut orig).map_err(|e| format!("GetWindowRect: {e}"))?;
        let w = (orig.right - orig.left).max(320);
        let h = (orig.bottom - orig.top).max(240);

        if mode == "offscreen-park" {
            let scr_w = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1920);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                scr_w + 120,
                40,
                w,
                h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        } else {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
        let mut cur = RECT::default();
        let _ = GetWindowRect(hwnd, &mut cur);
        Ok(AttachResult {
            ok: true,
            orig_x: orig.left,
            orig_y: orig.top,
            orig_w: w,
            orig_h: h,
            width: (cur.right - cur.left).max(1),
            height: (cur.bottom - cur.top).max(1),
        })
    }
}

pub fn release_window(hwnd_val: isize, x: i32, y: i32, w: i32, h: i32) {
    let hwnd = HWND(hwnd_val as *mut _);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return;
        }
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOP),
            x,
            y,
            w.max(200),
            h.max(150),
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}
