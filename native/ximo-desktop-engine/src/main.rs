//! Ximo-Agent Native Desktop Engine (Pure Computer Control — Zero Voice/Audio).
//!
//! Persistent NDJSON stdio daemon serving both foreground desktop control and
//! isolated-app background control from one lightweight native binary:
//! - In-memory WIC JPEG capture + sub-ms luma frame-change gating
//! - One-shot cached UIA subtree (`ElementFromHandleBuildCache`) + live handle actions
//! - Foreground `SendInput` + Clipboard snapshot-paste for fast Chinese/long text
//! - Background `PostMessageW` + `PrintWindow(PW_RENDERFULLCONTENT)`
//! - Dedicated Win32 LL mouse/keyboard hook for instant user takeover & double-Esc killswitch

mod capture;
mod input;
mod safety;
mod uia;
mod window;

use std::io::{self, BufRead, Write};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};

const PROTOCOL_VERSION: u32 = 1;

static STDOUT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn write_line(val: &Value) {
    let lock = STDOUT_LOCK.get_or_init(|| Mutex::new(()));
    if let Ok(_g) = lock.lock() {
        let mut out = io::stdout().lock();
        let _ = serde_json::to_writer(&mut out, val);
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }
}

pub fn emit_async_event(event: &str, data: Value) {
    write_line(&json!({
        "protocolVersion": PROTOCOL_VERSION,
        "event": event,
        "data": data,
    }));
}

#[derive(Deserialize)]
struct Request {
    id: String,
    cmd: String,
    #[serde(default)]
    args: Value,
}

#[derive(Serialize)]
struct Response {
    #[serde(rename = "protocolVersion")]
    protocol_version: u32,
    id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<Value>,
}

struct Engine {
    capture: capture::CaptureState,
    uia: uia::UiaStore,
}

impl Engine {
    fn new() -> Result<Self, String> {
        Ok(Self {
            capture: capture::CaptureState::new()?,
            uia: uia::UiaStore::new()?,
        })
    }

    fn handle(&mut self, cmd: &str, args: &Value) -> Result<Value, String> {
        let started = Instant::now();
        let res = match cmd {
            "ping" => Ok(json!({
                "engine": "ximo-desktop-engine",
                "version": env!("CARGO_PKG_VERSION"),
                "protocolVersion": PROTOCOL_VERSION,
                "userInputCount": safety::user_input_count(),
            })),

            "clear_stop" => {
                safety::clear_emergency_stop();
                Ok(json!({ "ok": true }))
            }

            "release_all" => {
                input::release_all_held();
                Ok(json!({ "ok": true }))
            }

            "list_windows" | "iso_list" => {
                let wins = window::list_windows();
                Ok(json!({ "ok": true, "windows": wins }))
            }

            "capture" => {
                let max_dim = args.get("maxDim").and_then(Value::as_u64).unwrap_or(1280) as u32;
                let quality = args.get("quality").and_then(Value::as_f64).unwrap_or(0.70) as f32;
                let frame = self.capture.capture_screen(max_dim, quality)?;
                Ok(json!({
                    "ok": true,
                    "width": frame.width,
                    "height": frame.height,
                    "sourceWidth": frame.source_width,
                    "sourceHeight": frame.source_height,
                    "screenshot": frame.jpeg_b64,
                    "diffScore": frame.diff_score,
                    "unchanged": frame.unchanged,
                }))
            }

            "wait_change" => {
                let timeout_ms = args.get("timeoutMs").and_then(Value::as_u64).unwrap_or(1500).min(8000);
                let max_dim = args.get("maxDim").and_then(Value::as_u64).unwrap_or(1280) as u32;
                let quality = args.get("quality").and_then(Value::as_f64).unwrap_or(0.70) as f32;
                let hwnd = args.get("hwnd").and_then(parse_hwnd);
                let deadline = Instant::now() + Duration::from_millis(timeout_ms);
                let mut changed = false;
                let mut last = None;
                while Instant::now() < deadline {
                    if let Some(why) = safety::is_interrupted() {
                        return Err(why.into());
                    }
                    let frame = match hwnd {
                        Some(h) => self.capture.capture_window(h, max_dim, quality)?,
                        None => self.capture.capture_screen(max_dim, quality)?,
                    };
                    if !frame.unchanged {
                        changed = true;
                        std::thread::sleep(Duration::from_millis(120));
                        let settled = match hwnd {
                            Some(h) => self.capture.capture_window(h, max_dim, quality)?,
                            None => self.capture.capture_screen(max_dim, quality)?,
                        };
                        last = Some(settled);
                        break;
                    }
                    last = Some(frame);
                    std::thread::sleep(Duration::from_millis(80));
                }
                let frame = match last {
                    Some(f) => f,
                    None => self.capture.capture_screen(max_dim, quality)?,
                };
                Ok(json!({
                    "ok": true,
                    "changed": changed,
                    "width": frame.width,
                    "height": frame.height,
                    "sourceWidth": frame.source_width,
                    "sourceHeight": frame.source_height,
                    "screenshot": frame.jpeg_b64,
                    "diffScore": frame.diff_score,
                }))
            }

            "uia_tree" | "iso_uia_tree" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd);
                let tree = self.uia.inspect_window(hwnd)?;
                Ok(serde_json::to_value(tree).unwrap_or_else(|_| json!({ "ok": true })))
            }

            "uia_act" | "iso_uia_act" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd);
                let query = args.get("query").and_then(Value::as_str).unwrap_or("");
                let action = args.get("uiaAction").and_then(Value::as_str).unwrap_or("invoke");
                let value = args.get("value").and_then(Value::as_str).unwrap_or("");
                let res = self.uia.act(hwnd, query, action, value)?;
                Ok(serde_json::to_value(res).unwrap_or_else(|_| json!({ "ok": true })))
            }

            "mouse_move" => {
                let x = args.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
                let y = args.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
                let human_glide = !args.get("instant").and_then(Value::as_bool).unwrap_or(false);
                safety::begin_action_batch();
                let r = input::drive_move(x, y, human_glide);
                safety::end_action_batch();
                r?;
                Ok(json!({ "ok": true, "via": if human_glide { "sendinput-glide" } else { "sendinput" } }))
            }

            "mouse_click" => {
                let x = args.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
                let y = args.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
                let button = args.get("button").and_then(Value::as_str).unwrap_or("left");
                let count = args.get("clickCount").and_then(Value::as_u64).unwrap_or(1) as u32;
                let human_glide = !args.get("instant").and_then(Value::as_bool).unwrap_or(false);
                safety::begin_action_batch();
                let r = input::drive_click(x, y, button, count, human_glide);
                safety::end_action_batch();
                r?;
                Ok(json!({ "ok": true, "via": if human_glide { "sendinput-glide" } else { "sendinput" } }))
            }

            "mouse_drag" => {
                let pts: Vec<(i32, i32)> = args
                    .get("path")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|p| {
                                Some((
                                    p.get("x")?.as_i64()? as i32,
                                    p.get("y")?.as_i64()? as i32,
                                ))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                safety::begin_action_batch();
                let r = input::drive_drag(&pts);
                safety::end_action_batch();
                r?;
                Ok(json!({ "ok": true, "via": "sendinput" }))
            }

            "mouse_scroll" => {
                let x = args.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
                let y = args.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
                let sx = args.get("scrollX").and_then(Value::as_i64).unwrap_or(0) as i32;
                let sy = args.get("scrollY").and_then(Value::as_i64).unwrap_or(0) as i32;
                safety::begin_action_batch();
                let r = input::drive_scroll(x, y, sx, sy);
                safety::end_action_batch();
                r?;
                Ok(json!({ "ok": true, "via": "sendinput" }))
            }

            "key_press" => {
                let keys: Vec<String> = args
                    .get("keys")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                    .unwrap_or_default();
                safety::begin_action_batch();
                let r = input::drive_key_press(&keys);
                safety::end_action_batch();
                r?;
                Ok(json!({ "ok": true, "via": "sendinput" }))
            }

            "key_type" => {
                let text = args.get("text").and_then(Value::as_str).unwrap_or("");
                safety::begin_action_batch();
                let r = input::drive_type_text(text);
                safety::end_action_batch();
                let via = r?;
                Ok(json!({ "ok": true, "via": via, "length": text.chars().count() }))
            }

            "input_batch" => {
                let steps = args
                    .get("steps")
                    .and_then(Value::as_array)
                    .ok_or("input_batch 需要 steps 数组")?;
                safety::begin_action_batch();
                let mut completed = 0usize;
                let mut results = Vec::with_capacity(steps.len());
                let mut failed: Option<(usize, String)> = None;
                for (i, step) in steps.iter().enumerate() {
                    if let Some(why) = safety::is_interrupted() {
                        input::release_all_held();
                        failed = Some((i, format!("已被中断 ({why})")));
                        break;
                    }
                    let sub_cmd = step.get("cmd").and_then(Value::as_str).unwrap_or("");
                    match self.handle(sub_cmd, step) {
                        Ok(v) => {
                            completed += 1;
                            results.push(v);
                        }
                        Err(e) => {
                            input::release_all_held();
                            failed = Some((i, e));
                            break;
                        }
                    }
                }
                safety::end_action_batch();
                if let Some((idx, err)) = failed {
                    return Err(format!("batch 第 {} 步中止: {err}", idx + 1));
                }
                Ok(json!({ "ok": true, "completed": completed, "results": results }))
            }

            // ── Isolated App Background Harness Commands ──
            "iso_attach" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd).ok_or("缺少 hwnd")?;
                let mode = args.get("mode").and_then(Value::as_str).unwrap_or("background-zorder");
                let res = window::attach_window(hwnd, mode)?;
                Ok(serde_json::to_value(res).unwrap_or_else(|_| json!({ "ok": true })))
            }

            "iso_release" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd).ok_or("缺少 hwnd")?;
                let x = args.get("x").and_then(Value::as_i64).unwrap_or(100) as i32;
                let y = args.get("y").and_then(Value::as_i64).unwrap_or(100) as i32;
                let w = args.get("width").and_then(Value::as_i64).unwrap_or(800) as i32;
                let h = args.get("height").and_then(Value::as_i64).unwrap_or(600) as i32;
                window::release_window(hwnd, x, y, w, h);
                Ok(json!({ "ok": true }))
            }

            "iso_capture" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd).ok_or("缺少 hwnd")?;
                let max_dim = args.get("maxDim").and_then(Value::as_u64).unwrap_or(1280) as u32;
                let quality = args.get("quality").and_then(Value::as_f64).unwrap_or(0.72) as f32;
                let frame = self.capture.capture_window(hwnd, max_dim, quality)?;
                Ok(json!({
                    "ok": true,
                    "width": frame.width,
                    "height": frame.height,
                    "sourceWidth": frame.source_width,
                    "sourceHeight": frame.source_height,
                    "screenshot": frame.jpeg_b64,
                    "diffScore": frame.diff_score,
                    "unchanged": frame.unchanged,
                }))
            }

            "iso_click" | "iso_double_click" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd).ok_or("缺少 hwnd")?;
                let x = args.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
                let y = args.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
                let button = args.get("button").and_then(Value::as_str).unwrap_or("left");
                let dbl = cmd == "iso_double_click"
                    || args.get("doubleClick").and_then(Value::as_bool).unwrap_or(false);
                input::iso_click(hwnd, x, y, button, dbl)?;
                Ok(json!({ "ok": true, "via": "post-message" }))
            }

            "iso_scroll" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd).ok_or("缺少 hwnd")?;
                let x = args.get("x").and_then(Value::as_i64).unwrap_or(200) as i32;
                let y = args.get("y").and_then(Value::as_i64).unwrap_or(200) as i32;
                let delta = args.get("delta").and_then(Value::as_i64).unwrap_or(-3) as i32;
                input::iso_scroll(hwnd, x, y, delta)?;
                Ok(json!({ "ok": true, "via": "post-message" }))
            }

            "iso_type" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd).ok_or("缺少 hwnd")?;
                let text = args.get("text").and_then(Value::as_str).unwrap_or("");
                let x = args.get("x").and_then(Value::as_i64).unwrap_or(-1) as i32;
                let y = args.get("y").and_then(Value::as_i64).unwrap_or(-1) as i32;
                input::iso_type(hwnd, text, x, y)?;
                Ok(json!({ "ok": true, "via": "wm-char", "length": text.chars().count() }))
            }

            "iso_key" => {
                let hwnd = args.get("hwnd").and_then(parse_hwnd).ok_or("缺少 hwnd")?;
                let vk = args.get("vk").and_then(Value::as_u64).ok_or("缺少 vk")? as u16;
                let ctrl = args.get("ctrl").and_then(Value::as_bool).unwrap_or(false);
                let shift = args.get("shift").and_then(Value::as_bool).unwrap_or(false);
                let alt = args.get("alt").and_then(Value::as_bool).unwrap_or(false);
                input::iso_key(hwnd, vk, ctrl, shift, alt)?;
                Ok(json!({ "ok": true, "via": "post-message" }))
            }

            other => Err(format!("未知引擎命令: {other}")),
        };

        res.map(|mut v| {
            if let Some(obj) = v.as_object_mut() {
                obj.insert(
                    "elapsedMs".into(),
                    json!((started.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0),
                );
            }
            v
        })
    }
}

fn parse_hwnd(v: &Value) -> Option<isize> {
    if let Some(n) = v.as_i64() {
        return Some(n as isize);
    }
    v.as_str().and_then(|s| s.trim().parse::<isize>().ok())
}

fn main() {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }

    safety::spawn_hook_thread();

    let mut engine = match Engine::new() {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[ximo-desktop-engine] init failed: {e}");
            std::process::exit(1);
        }
    };

    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(raw) = line else { break };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Request = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                write_line(&json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "id": "",
                    "ok": false,
                    "error": { "message": format!("JSON 解析失败: {e}") }
                }));
                continue;
            }
        };

        let resp = match engine.handle(&req.cmd, &req.args) {
            Ok(result) => Response {
                protocol_version: PROTOCOL_VERSION,
                id: req.id,
                ok: true,
                result: Some(result),
                error: None,
            },
            Err(msg) => Response {
                protocol_version: PROTOCOL_VERSION,
                id: req.id,
                ok: false,
                result: None,
                error: Some(json!({ "message": msg })),
            },
        };
        write_line(&serde_json::to_value(resp).unwrap_or_else(|_| json!({ "ok": false })));
    }

    // Fail-safe cleanup: never leave keys/mouse buttons held down on exit
    input::release_all_held();
    unsafe { CoUninitialize() };
}
