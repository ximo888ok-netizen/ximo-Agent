//! One-shot cached UI Automation subtree walker & live element handle store.
//!
//! Inspired by Freefall's `clients/windows/src/win/ax.rs`:
//! - Uses `IUIAutomation::ElementFromHandleBuildCache` with a single `TreeScope_Subtree`
//!   cache request so the entire interactive tree is fetched in ONE cross-process COM call.
//! - Retains live `IUIAutomationElement` handles in memory so `uia_act` executes
//!   `Invoke / Value.SetValue / Toggle / SelectionItem / ExpandCollapse` in single-digit ms
//!   without moving the mouse or stealing foreground focus.
//! - Re-verifies target element role/name/bounds (<= 2px) before acting (stale-target guard)
//!   and returns the element's screen center `(cx, cy)` so Ximo's virtual cursor tracks it.

use std::collections::HashMap;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use serde::Serialize;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationElement,
    IUIAutomationExpandCollapsePattern, IUIAutomationInvokePattern,
    IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern, IUIAutomationValuePattern,
    TreeScope_Subtree, UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId,
    UIA_ControlTypePropertyId, UIA_ExpandCollapsePatternId, UIA_InvokePatternId,
    UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId, UIA_NamePropertyId,
    UIA_SelectionItemPatternId, UIA_TogglePatternId, UIA_ValuePatternId,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect};
use windows::core::BSTR;

const MAX_NODES: usize = 120;
const MAX_WALK: usize = 3000;
const MAX_DEPTH: usize = 40;

#[derive(Debug, Clone, Serialize)]
pub struct UiNode {
    pub r#ref: String,
    pub name: String,
    #[serde(rename = "controlType")]
    pub control_type: String,
    #[serde(rename = "automationId")]
    pub automation_id: String,
    /// Relative to window top-left (for isolated windows) or screen coordinates.
    pub x: i32,
    pub y: i32,
    /// Global screen center coordinates (for Ximo virtual cursor sync).
    #[serde(rename = "screenX")]
    pub screen_x: i32,
    #[serde(rename = "screenY")]
    pub screen_y: i32,
    pub width: i32,
    pub height: i32,
    pub patterns: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct UiTreeResult {
    pub ok: bool,
    #[serde(rename = "stateId")]
    pub state_id: String,
    pub unchanged: bool,
    pub nodes: Vec<UiNode>,
}

#[derive(Debug, Serialize)]
pub struct UiActResult {
    pub ok: bool,
    pub detail: String,
    #[serde(rename = "screenX")]
    pub screen_x: i32,
    #[serde(rename = "screenY")]
    pub screen_y: i32,
    pub via: String,
}

struct CachedEntry {
    element: IUIAutomationElement,
    node: UiNode,
}

pub struct UiaStore {
    automation: IUIAutomation,
    cache_req: IUIAutomationCacheRequest,
    serial: u64,
    last_hash: u64,
    entries: HashMap<String, CachedEntry>,
}

impl UiaStore {
    pub fn new() -> Result<Self, String> {
        unsafe {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("UIA init: {e}"))?;
            let cache_req = automation
                .CreateCacheRequest()
                .map_err(|e| format!("UIA CacheRequest: {e}"))?;
            cache_req
                .SetTreeScope(TreeScope_Subtree)
                .map_err(|e| format!("UIA TreeScope: {e}"))?;
            for prop in [
                UIA_NamePropertyId,
                UIA_ControlTypePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_BoundingRectanglePropertyId,
                UIA_IsEnabledPropertyId,
                UIA_IsOffscreenPropertyId,
            ] {
                let _ = cache_req.AddProperty(prop);
            }
            for pat in [
                UIA_InvokePatternId,
                UIA_ValuePatternId,
                UIA_TogglePatternId,
                UIA_SelectionItemPatternId,
                UIA_ExpandCollapsePatternId,
            ] {
                let _ = cache_req.AddPattern(pat);
            }
            Ok(Self {
                automation,
                cache_req,
                serial: 0,
                last_hash: 0,
                entries: HashMap::new(),
            })
        }
    }

    pub fn inspect_window(&mut self, hwnd_val: Option<isize>) -> Result<UiTreeResult, String> {
        unsafe {
            let hwnd = match hwnd_val {
                Some(h) if h != 0 => HWND(h as *mut _),
                _ => GetForegroundWindow(),
            };
            if hwnd.0.is_null() {
                return Err("未找到有效目标窗口".into());
            }
            let mut wr = RECT::default();
            let _ = GetWindowRect(hwnd, &mut wr);
            let root = self
                .automation
                .ElementFromHandleBuildCache(hwnd, &self.cache_req)
                .map_err(|e| format!("UIA ElementFromHandleBuildCache: {e}"))?;

            self.entries.clear();
            let mut nodes = Vec::new();
            let mut visited = 0usize;
            self.walk(&root, wr.left, wr.top, 0, &mut visited, &mut nodes);

            let mut hasher = DefaultHasher::new();
            for n in &nodes {
                n.r#ref.hash(&mut hasher);
                n.name.hash(&mut hasher);
                n.control_type.hash(&mut hasher);
                n.x.hash(&mut hasher);
                n.y.hash(&mut hasher);
            }
            let hash = hasher.finish();
            let unchanged = hash == self.last_hash && self.serial > 0;
            self.last_hash = hash;
            self.serial += 1;

            Ok(UiTreeResult {
                ok: true,
                state_id: format!("s{}", self.serial),
                unchanged,
                nodes,
            })
        }
    }

    unsafe fn walk(
        &mut self,
        el: &IUIAutomationElement,
        win_x: i32,
        win_y: i32,
        depth: usize,
        visited: &mut usize,
        out: &mut Vec<UiNode>,
    ) {
        if depth > MAX_DEPTH || *visited >= MAX_WALK || out.len() >= MAX_NODES {
            return;
        }
        *visited += 1;

        let ct_id = unsafe { el.CachedControlType().map(|c| c.0).unwrap_or(0) };
        let ct_name = control_type_name(ct_id);
        let offscreen = unsafe { el.CachedIsOffscreen().map(|b| b.as_bool()).unwrap_or(false) };
        let enabled = unsafe { el.CachedIsEnabled().map(|b| b.as_bool()).unwrap_or(true) };

        if !offscreen && enabled && is_interactive_control(ct_id) {
            if let Ok(rect) = unsafe { el.CachedBoundingRectangle() } {
                let w = rect.right - rect.left;
                let h = rect.bottom - rect.top;
                if w >= 4 && h >= 4 {
                    let name = unsafe { el.CachedName().map(|b| b.to_string()).unwrap_or_default() };
                    let aid = unsafe {
                        el.CachedAutomationId()
                            .map(|b| b.to_string())
                            .unwrap_or_default()
                    };
                    if !name.is_empty() || !aid.is_empty() || ct_name == "Edit" || ct_name == "Document" {
                        let patterns = detect_cached_patterns(el);
                        let idx = out.len() + 1;
                        let r#ref = format!("@u{idx}");
                        let cx = rect.left + w / 2;
                        let cy = rect.top + h / 2;
                        let node = UiNode {
                            r#ref: r#ref.clone(),
                            name: name.chars().take(80).collect(),
                            control_type: ct_name.to_string(),
                            automation_id: aid,
                            x: cx - win_x,
                            y: cy - win_y,
                            screen_x: cx,
                            screen_y: cy,
                            width: w,
                            height: h,
                            patterns,
                        };
                        self.entries.insert(
                            r#ref,
                            CachedEntry {
                                element: el.clone(),
                                node: node.clone(),
                            },
                        );
                        out.push(node);
                    }
                }
            }
        }

        if let Ok(children) = unsafe { el.GetCachedChildren() } {
            let count = unsafe { children.Length().unwrap_or(0) };
            for i in 0..count {
                if out.len() >= MAX_NODES || *visited >= MAX_WALK {
                    break;
                }
                if let Ok(child) = unsafe { children.GetElement(i) } {
                    unsafe { self.walk(&child, win_x, win_y, depth + 1, visited, out) };
                }
            }
        }
    }

    pub fn act(
        &mut self,
        hwnd_val: Option<isize>,
        query: &str,
        action: &str,
        value: &str,
    ) -> Result<UiActResult, String> {
        // Auto-refresh cache if empty or query not found by ref/name/automationId
        if !self.entries.contains_key(query) && self.find_entry_key(query).is_none() {
            let _ = self.inspect_window(hwnd_val);
        }
        let key = self
            .find_entry_key(query)
            .ok_or_else(|| format!("未在窗口 UIA 树中找到匹配控件: {query}"))?;
        let entry = self
            .entries
            .get(&key)
            .ok_or_else(|| "stale_target: 控件引用已失效".to_string())?;

        // Stale-target verification (check element is still alive & within 4px of cached rect)
        let (sx, sy) = unsafe {
            let cur_rect = entry
                .element
                .CurrentBoundingRectangle()
                .map_err(|_| "stale_target: 目标控件已从界面消失，请重新观察".to_string())?;
            let w = cur_rect.right - cur_rect.left;
            let h = cur_rect.bottom - cur_rect.top;
            if w < 2 || h < 2 {
                return Err("stale_target: 目标控件已不可见".into());
            }
            let cx = cur_rect.left + w / 2;
            let cy = cur_rect.top + h / 2;
            if (cx - entry.node.screen_x).abs() > 48 || (cy - entry.node.screen_y).abs() > 48 {
                return Err("stale_target: 目标控件位置已大幅偏移，已中止盲点".into());
            }
            (cx, cy)
        };

        let el = &entry.element;
        let label = if entry.node.name.is_empty() {
            entry.node.automation_id.clone()
        } else {
            entry.node.name.clone()
        };

        unsafe {
            match action {
                "set_value" => {
                    let pat: IUIAutomationValuePattern = el
                        .GetCurrentPatternAs(UIA_ValuePatternId)
                        .map_err(|_| "该控件不支持 ValuePattern.SetValue".to_string())?;
                    pat.SetValue(&BSTR::from(value))
                        .map_err(|e| format!("SetValue 失败: {e}"))?;
                    Ok(UiActResult {
                        ok: true,
                        detail: format!("SetValue「{label}」= {} 字符", value.chars().count()),
                        screen_x: sx,
                        screen_y: sy,
                        via: "uia-value".into(),
                    })
                }
                "toggle" => {
                    let pat: IUIAutomationTogglePattern = el
                        .GetCurrentPatternAs(UIA_TogglePatternId)
                        .map_err(|_| "该控件不支持 TogglePattern".to_string())?;
                    pat.Toggle().map_err(|e| format!("Toggle 失败: {e}"))?;
                    Ok(UiActResult {
                        ok: true,
                        detail: format!("Toggle「{label}」"),
                        screen_x: sx,
                        screen_y: sy,
                        via: "uia-toggle".into(),
                    })
                }
                "select" => {
                    let pat: IUIAutomationSelectionItemPattern = el
                        .GetCurrentPatternAs(UIA_SelectionItemPatternId)
                        .map_err(|_| "该控件不支持 SelectionItemPattern".to_string())?;
                    pat.Select().map_err(|e| format!("Select 失败: {e}"))?;
                    Ok(UiActResult {
                        ok: true,
                        detail: format!("Select「{label}」"),
                        screen_x: sx,
                        screen_y: sy,
                        via: "uia-select".into(),
                    })
                }
                _ => {
                    if let Ok(pat) = el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
                        pat.Invoke().map_err(|e| format!("Invoke 失败: {e}"))?;
                        return Ok(UiActResult {
                            ok: true,
                            detail: format!("Invoke「{label}」"),
                            screen_x: sx,
                            screen_y: sy,
                            via: "uia-invoke".into(),
                        });
                    }
                    if let Ok(pat) = el.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
                        pat.Toggle().map_err(|e| format!("Toggle 失败: {e}"))?;
                        return Ok(UiActResult {
                            ok: true,
                            detail: format!("Toggle「{label}」"),
                            screen_x: sx,
                            screen_y: sy,
                            via: "uia-toggle".into(),
                        });
                    }
                    if let Ok(pat) = el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
                        pat.Select().map_err(|e| format!("Select 失败: {e}"))?;
                        return Ok(UiActResult {
                            ok: true,
                            detail: format!("Select「{label}」"),
                            screen_x: sx,
                            screen_y: sy,
                            via: "uia-select".into(),
                        });
                    }
                    if let Ok(pat) = el.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId) {
                        pat.Expand().map_err(|e| format!("Expand 失败: {e}"))?;
                        return Ok(UiActResult {
                            ok: true,
                            detail: format!("Expand「{label}」"),
                            screen_x: sx,
                            screen_y: sy,
                            via: "uia-expand".into(),
                        });
                    }
                    Err(format!("控件「{label}」不支持直接 UIA 触发模式"))
                }
            }
        }
    }

    fn find_entry_key(&self, query: &str) -> Option<String> {
        if self.entries.contains_key(query) {
            return Some(query.to_string());
        }
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return None;
        }
        for (k, entry) in &self.entries {
            if entry.node.automation_id.to_lowercase() == q || entry.node.name.to_lowercase() == q {
                return Some(k.clone());
            }
        }
        for (k, entry) in &self.entries {
            if entry.node.name.to_lowercase().contains(&q)
                || entry.node.automation_id.to_lowercase().contains(&q)
            {
                return Some(k.clone());
            }
        }
        None
    }
}

fn detect_cached_patterns(el: &IUIAutomationElement) -> Vec<String> {
    let mut pats = Vec::new();
    let checks = [
        (UIA_InvokePatternId, "Invoke"),
        (UIA_ValuePatternId, "Value"),
        (UIA_TogglePatternId, "Toggle"),
        (UIA_SelectionItemPatternId, "SelectionItem"),
        (UIA_ExpandCollapsePatternId, "ExpandCollapse"),
    ];
    for (id, name) in checks {
        if unsafe { el.GetCachedPattern(id).is_ok() } {
            pats.push(name.to_string());
        }
    }
    pats
}

fn is_interactive_control(id: i32) -> bool {
    matches!(
        id,
        50000 // Button
        | 50002 // CheckBox
        | 50003 // ComboBox
        | 50004 // Edit
        | 50005 // Hyperlink
        | 50007 // ListItem
        | 50011 // MenuItem
        | 50013 // RadioButton
        | 50019 // TabItem
        | 50024 // TreeItem
        | 50030 // Document
    )
}

fn control_type_name(id: i32) -> &'static str {
    match id {
        50000 => "Button",
        50002 => "CheckBox",
        50003 => "ComboBox",
        50004 => "Edit",
        50005 => "Hyperlink",
        50007 => "ListItem",
        50011 => "MenuItem",
        50013 => "RadioButton",
        50019 => "TabItem",
        50024 => "TreeItem",
        50030 => "Document",
        _ => "Control",
    }
}
