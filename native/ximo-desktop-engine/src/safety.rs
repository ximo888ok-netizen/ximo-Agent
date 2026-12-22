//! Hardware-level user-takeover & double-Esc emergency killswitch via Win32 LL hooks.
//!
//! Pure computer-control safety layer (zero voice/audio):
//! - Events injected by Ximo carry `XIMO_EVENT_TAG` in `dwExtraInfo` and are ignored.
//! - Any physical user mouse/key input while a batch is active sets `takeover` immediately.
//! - Pressing `Esc` twice within `DOUBLE_ESC_WINDOW_MS` (400 ms) sets `emergency_stop`.
//! - Both events emit asynchronous NDJSON notifications on stdout so Ximo-Agent aborts
//!   its tool loop and updates the full-screen overlay immediately.

use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, HHOOK, KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT,
    SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL,
    WM_KEYDOWN, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN,
    WM_SYSKEYDOWN,
};

/// Unique tag stamped onto `MOUSEINPUT.dwExtraInfo` and `KEYBDINPUT.dwExtraInfo`
/// so the low-level hook cleanly distinguishes Ximo actions from human input.
pub const XIMO_EVENT_TAG: usize = 0x5849_4D4F; // "XIMO"

const VK_ESCAPE: u32 = 0x1B;
const DOUBLE_ESC_WINDOW_MS: u64 = 400;
/// Low-level hook injected flags: ignore driver/RDP/ToDesk re-injected synthetic input
const LLKHF_INJECTED: u32 = 0x10;
const LLMHF_INJECTED: u32 = 0x01;
/// Minimum intentional human mouse movement (px) before WM_MOUSEMOVE triggers user_takeover,
/// preventing 1px optical sensor jitter or touchpad drift from aborting an active click/glide.
const MOUSE_TAKEOVER_MIN_PX: i32 = 24;

/// Side-specific modifier virtual keys: L/R Shift, Ctrl, Alt, Win.
pub const MODIFIER_VKS: [u16; 8] = [0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C];

/// Nesting depth counter so `input_batch` sub-commands never reset `TAKEOVER_FLAG` or turn off
/// `BATCH_ACTIVE` mid-batch.
static BATCH_DEPTH: AtomicUsize = AtomicUsize::new(0);
static TAKEOVER_FLAG: AtomicBool = AtomicBool::new(false);
static EMERGENCY_STOP_FLAG: AtomicBool = AtomicBool::new(false);
static USER_INPUT_COUNT: AtomicU64 = AtomicU64::new(0);
static LAST_ESC_MS: AtomicU64 = AtomicU64::new(0);
static ANCHOR_MOUSE_SET: AtomicBool = AtomicBool::new(false);
static ANCHOR_MOUSE_X: AtomicI32 = AtomicI32::new(0);
static ANCHOR_MOUSE_Y: AtomicI32 = AtomicI32::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn user_input_count() -> u64 {
    USER_INPUT_COUNT.load(Ordering::Relaxed)
}

pub fn begin_action_batch() {
    let prev = BATCH_DEPTH.fetch_add(1, Ordering::SeqCst);
    if prev == 0 {
        TAKEOVER_FLAG.store(false, Ordering::SeqCst);
        ANCHOR_MOUSE_SET.store(false, Ordering::SeqCst);
    }
}

pub fn end_action_batch() {
    let _ = BATCH_DEPTH.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| Some(v.saturating_sub(1)));
}

fn is_batch_active() -> bool {
    BATCH_DEPTH.load(Ordering::SeqCst) > 0
}

pub fn is_interrupted() -> Option<&'static str> {
    if EMERGENCY_STOP_FLAG.load(Ordering::SeqCst) {
        return Some("emergency_stop");
    }
    if TAKEOVER_FLAG.load(Ordering::SeqCst) {
        return Some("user_takeover");
    }
    None
}

pub fn clear_emergency_stop() {
    EMERGENCY_STOP_FLAG.store(false, Ordering::SeqCst);
    TAKEOVER_FLAG.store(false, Ordering::SeqCst);
    ANCHOR_MOUSE_SET.store(false, Ordering::SeqCst);
}

/// Refuse injecting plain foreground input while the human holds a modifier key,
/// preventing accidental system shortcuts (e.g. human holds Ctrl while agent types 'w').
pub fn check_modifier_guard(agent_held: &[u16]) -> Result<(), String> {
    for &vk in &MODIFIER_VKS {
        if agent_held.contains(&vk) {
            continue;
        }
        // SAFETY: pure state read
        let down = unsafe { GetAsyncKeyState(vk as i32) } < 0;
        if down {
            return Err("modifier_held: 用户正在按住修饰键，已暂缓输入以防误触发快捷键".into());
        }
    }
    Ok(())
}

unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let msg = wparam.0 as u32;
        if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
            let kb = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
            let is_injected = (kb.flags.0 & LLKHF_INJECTED) != 0;
            if kb.dwExtraInfo != XIMO_EVENT_TAG && !is_injected {
                USER_INPUT_COUNT.fetch_add(1, Ordering::Relaxed);
                if kb.vkCode == VK_ESCAPE {
                    let now = now_ms();
                    let prev = LAST_ESC_MS.swap(now, Ordering::SeqCst);
                    if prev > 0 && now.saturating_sub(prev) <= DOUBLE_ESC_WINDOW_MS {
                        EMERGENCY_STOP_FLAG.store(true, Ordering::SeqCst);
                        crate::emit_async_event(
                            "emergency_stop",
                            serde_json::json!({ "reason": "double_esc", "atMs": now }),
                        );
                    }
                } else if is_batch_active() {
                    if !TAKEOVER_FLAG.swap(true, Ordering::SeqCst) {
                        crate::emit_async_event(
                            "user_takeover",
                            serde_json::json!({ "source": "keyboard", "vk": kb.vkCode }),
                        );
                    }
                }
            }
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let msg = wparam.0 as u32;
        if matches!(
            msg,
            WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_MOUSEWHEEL | WM_MOUSEMOVE
        ) {
            let ms = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
            let is_injected = (ms.flags & LLMHF_INJECTED) != 0;
            if ms.dwExtraInfo != XIMO_EVENT_TAG && !is_injected {
                USER_INPUT_COUNT.fetch_add(1, Ordering::Relaxed);
                if is_batch_active() {
                    let triggered = if msg == WM_MOUSEMOVE {
                        if !ANCHOR_MOUSE_SET.swap(true, Ordering::SeqCst) {
                            ANCHOR_MOUSE_X.store(ms.pt.x, Ordering::SeqCst);
                            ANCHOR_MOUSE_Y.store(ms.pt.y, Ordering::SeqCst);
                            false
                        } else {
                            let dx = (ms.pt.x - ANCHOR_MOUSE_X.load(Ordering::SeqCst)).abs();
                            let dy = (ms.pt.y - ANCHOR_MOUSE_Y.load(Ordering::SeqCst)).abs();
                            dx >= MOUSE_TAKEOVER_MIN_PX || dy >= MOUSE_TAKEOVER_MIN_PX
                        }
                    } else {
                        true
                    };
                    if triggered && !TAKEOVER_FLAG.swap(true, Ordering::SeqCst) {
                        crate::emit_async_event(
                            "user_takeover",
                            serde_json::json!({ "source": "mouse", "x": ms.pt.x, "y": ms.pt.y }),
                        );
                    }
                }
            }
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Spawn the dedicated Win32 message-pump thread hosting LL mouse/keyboard hooks.
pub fn spawn_hook_thread() {
    std::thread::Builder::new()
        .name("ximo-safety-hook".into())
        .spawn(|| unsafe {
            let kb_hook: HHOOK = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), None, 0) {
                Ok(h) => h,
                Err(_) => return,
            };
            let ms_hook: HHOOK = match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), None, 0) {
                Ok(h) => h,
                Err(_) => {
                    let _ = UnhookWindowsHookEx(kb_hook);
                    return;
                }
            };
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let _ = UnhookWindowsHookEx(ms_hook);
            let _ = UnhookWindowsHookEx(kb_hook);
        })
        .ok();
}
