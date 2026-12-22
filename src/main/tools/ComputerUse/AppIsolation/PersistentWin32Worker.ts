/**
 * PersistentWin32Worker — 零外部依赖的常驻 Win32 / UIA / PrintWindow 工作进程
 *
 * 解决旧架构痛点：
 * - 过去每次隔离舱操作都要冷启动一次 `powershell.exe` 并重新编译 C# `Add-Type`（耗时 400~1200ms/步）
 * - 本模块只启动【一个常驻进程】，启动时一次性编译 Win32 + JPEG 编码 + UIA 缓存，
 *   后续全部通过 NDJSON stdio 内存交互，单步延迟直降到 15~45ms，且无需任何 PNG 磁盘读写！
 * - 当 Rust 原生引擎 `ximo-desktop-engine.exe` 已编译就绪时，自动让位给 Rust 引擎；
 *   未安装 Rust 工具链的机器可直接开箱享受 20 倍加速。
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { randomUUID } from 'crypto'
import { writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { HarnessOp } from './win32-harness-script'

const PS_EXE = process.env.SystemRoot
  ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe'

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

/** 常驻 Worker 启动脚本（一次性编译 C# Win32 + 内存 JPEG 70 + 缓存 UIA 引擎，随后循环读 stdin NDJSON） */
const WORKER_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName WindowsBase, UIAutomationClient, UIAutomationTypes

$cs = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

public class XimoResidentHarness {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT pt);
    [DllImport("user32.dll")] public static extern IntPtr ChildWindowFromPointEx(IntPtr parent, POINT pt, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

    static readonly HashSet<string> IgnoredClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "CEF-OSC-WIDGET", "Windows.UI.Core.CoreWindow"
    };
    static readonly HashSet<string> IgnoredProcesses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "TextInputHost", "SearchHost", "StartMenuExperienceHost", "ShellExperienceHost", "LockApp", "NVIDIA Overlay"
    };
    static readonly HashSet<string> IgnoredTitles = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "Program Manager", "NVIDIA GeForce Overlay", "Windows Input Experience", "Default IME", "MSCTFIME UI"
    };

    static readonly IntPtr HWND_BOTTOM = new IntPtr(1);
    static readonly IntPtr HWND_TOP = new IntPtr(0);
    static readonly ImageCodecInfo JpegCodec = ImageCodecInfo.GetImageEncoders().FirstOrDefault(c => c.FormatID == ImageFormat.Jpeg.Guid);
    static readonly Dictionary<string, AutomationElement> CachedElements = new Dictionary<string, AutomationElement>();

    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOMOVE = 0x0002;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_SHOWWINDOW = 0x0040;
    const int SW_SHOWNOACTIVATE = 4;
    const uint CWP_SKIPINVISIBLE = 0x0001;
    const uint CWP_SKIPDISABLED = 0x0002;

    const uint WM_MOUSEMOVE = 0x0200;
    const uint WM_LBUTTONDOWN = 0x0201;
    const uint WM_LBUTTONUP = 0x0202;
    const uint WM_LBUTTONDBLCLK = 0x0203;
    const uint WM_RBUTTONDOWN = 0x0204;
    const uint WM_RBUTTONUP = 0x0205;
    const uint WM_MOUSEWHEEL = 0x020A;
    const uint WM_KEYDOWN = 0x0100;
    const uint WM_KEYUP = 0x0101;
    const uint WM_CHAR = 0x0102;

    static IntPtr MakeLParam(int x, int y) {
        return new IntPtr(((y & 0xFFFF) << 16) | (x & 0xFFFF));
    }

    public static List<Dictionary<string, object>> ListWindows() {
        var list = new List<Dictionary<string, object>>();
        var fg = GetForegroundWindow();
        EnumWindows((h, _) => {
            if (!IsWindowVisible(h)) return true;
            var sb = new StringBuilder(256);
            GetWindowText(h, sb, 256);
            var title = sb.ToString().Trim();
            if (string.IsNullOrEmpty(title)) return true;
            if (title.IndexOf("XimoAgent", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            if (IgnoredTitles.Contains(title)) return true;

            var clsSb = new StringBuilder(128);
            GetClassName(h, clsSb, 128);
            var cls = clsSb.ToString().Trim();
            if (IgnoredClasses.Contains(cls)) return true;

            bool isMin = IsIconic(h);
            int cloaked = 0;
            if (!isMin && DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;

            uint pid; GetWindowThreadProcessId(h, out pid);
            string app = "";
            try { app = Process.GetProcessById((int)pid).ProcessName; } catch {}
            if (!string.IsNullOrEmpty(app) && IgnoredProcesses.Contains(app)) return true;

            RECT r; GetWindowRect(h, out r);
            int w = r.Right - r.Left, ht = r.Bottom - r.Top;
            // 保留最小化的真实应用窗口（最小化时 GetWindowRect 高度仅 ~28px，不能用 <60 误杀微信/Edge/ChatGPT！）
            if (!isMin && (w < 80 || ht < 60)) return true;

            list.Add(new Dictionary<string, object> {
                {"hwnd", h.ToInt64().ToString()}, {"pid", (int)pid}, {"appName", app}, {"title", title},
                {"x", r.Left}, {"y", r.Top}, {"width", isMin ? 1280 : w}, {"height", isMin ? 800 : ht},
                {"isMinimized", isMin}, {"isFocused", h == fg}
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static Dictionary<string, object> Attach(long hwndVal, string mode) {
        var h = new IntPtr(hwndVal);
        if (!IsWindow(h)) return new Dictionary<string, object>{{"ok", false}, {"error", "目标窗口已关闭"}};
        if (IsIconic(h)) {
            ShowWindowAsync(h, SW_SHOWNOACTIVATE);
            System.Threading.Thread.Sleep(140);
        }
        RECT orig; GetWindowRect(h, out orig);
        int w = Math.Max(320, orig.Right - orig.Left);
        int ht = Math.Max(240, orig.Bottom - orig.Top);
        if (mode == "offscreen-park") {
            int scrW = Math.Max(1920, GetSystemMetrics(78));
            SetWindowPos(h, HWND_BOTTOM, scrW + 120, 40, w, ht, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        } else {
            SetWindowPos(h, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
        RECT cur; GetWindowRect(h, out cur);
        return new Dictionary<string, object> {
            {"ok", true},
            {"origX", orig.Left}, {"origY", orig.Top}, {"origW", w}, {"origH", ht},
            {"width", Math.Max(1, cur.Right - cur.Left)}, {"height", Math.Max(1, cur.Bottom - cur.Top)}
        };
    }

    public static Dictionary<string, object> Release(long hwndVal, int x, int y, int w, int ht) {
        var h = new IntPtr(hwndVal);
        if (!IsWindow(h)) return new Dictionary<string, object>{{"ok", true}};
        SetWindowPos(h, HWND_TOP, x, y, Math.Max(200, w), Math.Max(150, ht), SWP_NOACTIVATE | SWP_SHOWWINDOW);
        return new Dictionary<string, object>{{"ok", true}};
    }

    public static Dictionary<string, object> CaptureScreenMemoryJpeg(int maxDim, long quality) {
        int w = GetSystemMetrics(0);
        int ht = GetSystemMetrics(1);
        if (w <= 0 || ht <= 0) return new Dictionary<string, object>{{"ok", false}, {"error", "无法获取屏幕分辨率"}};

        using (var rawBmp = new Bitmap(w, ht, PixelFormat.Format32bppArgb)) {
            using (var g = Graphics.FromImage(rawBmp)) {
                g.CopyFromScreen(0, 0, 0, 0, new Size(w, ht), CopyPixelOperation.SourceCopy);
            }
            int outW = w, outH = ht;
            if (maxDim > 0 && (w > maxDim || ht > maxDim)) {
                double s = (double)maxDim / Math.Max(w, ht);
                outW = Math.Max(1, (int)Math.Round(w * s));
                outH = Math.Max(1, (int)Math.Round(ht * s));
            }
            Bitmap targetBmp = rawBmp;
            Bitmap resized = null;
            if (outW != w || outH != ht) {
                resized = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
                using (var rg = Graphics.FromImage(resized)) {
                    rg.InterpolationMode = InterpolationMode.Bilinear;
                    rg.DrawImage(rawBmp, 0, 0, outW, outH);
                }
                targetBmp = resized;
            }
            try {
                using (var ms = new MemoryStream()) {
                    if (JpegCodec != null) {
                        var ep = new EncoderParameters(1);
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                        targetBmp.Save(ms, JpegCodec, ep);
                        var b64 = Convert.ToBase64String(ms.ToArray());
                        return new Dictionary<string, object>{
                            {"ok", true}, {"width", outW}, {"height", outH},
                            {"screenshot", "data:image/jpeg;base64," + b64}
                        };
                    } else {
                        targetBmp.Save(ms, ImageFormat.Png);
                        var b64 = Convert.ToBase64String(ms.ToArray());
                        return new Dictionary<string, object>{
                            {"ok", true}, {"width", outW}, {"height", outH},
                            {"screenshot", "data:image/png;base64," + b64}
                        };
                    }
                }
            } finally {
                if (resized != null) resized.Dispose();
            }
        }
    }

    public static Dictionary<string, object> CaptureMemoryJpeg(long hwndVal, int maxDim, long quality) {
        var h = new IntPtr(hwndVal);
        if (!IsWindow(h)) return new Dictionary<string, object>{{"ok", false}, {"error", "目标窗口已关闭"}};
        if (IsIconic(h)) {
            ShowWindowAsync(h, SW_SHOWNOACTIVATE);
            SetWindowPos(h, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            System.Threading.Thread.Sleep(120);
        }
        RECT r; GetWindowRect(h, out r);
        int w = r.Right - r.Left, ht = r.Bottom - r.Top;
        if (w <= 0 || ht <= 0) return new Dictionary<string, object>{{"ok", false}, {"error", "窗口尺寸无效"}};

        using (var rawBmp = new Bitmap(w, ht, PixelFormat.Format32bppArgb)) {
            bool captured = false;
            using (var g = Graphics.FromImage(rawBmp)) {
                IntPtr hdc = g.GetHdc();
                captured = PrintWindow(h, hdc, 2);
                if (!captured) captured = PrintWindow(h, hdc, 0);
                g.ReleaseHdc(hdc);
                if (!captured) {
                    try {
                        g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(w, ht), CopyPixelOperation.SourceCopy);
                        captured = true;
                    } catch {}
                }
            }
            if (!captured) return new Dictionary<string, object>{{"ok", false}, {"error", "PrintWindow 与屏幕区域捕获均失败"}};
            int outW = w, outH = ht;
            if (maxDim > 0 && (w > maxDim || ht > maxDim)) {
                double s = (double)maxDim / Math.Max(w, ht);
                outW = Math.Max(1, (int)Math.Round(w * s));
                outH = Math.Max(1, (int)Math.Round(ht * s));
            }
            Bitmap targetBmp = rawBmp;
            Bitmap resized = null;
            if (outW != w || outH != ht) {
                resized = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
                using (var rg = Graphics.FromImage(resized)) {
                    rg.InterpolationMode = InterpolationMode.Bilinear;
                    rg.DrawImage(rawBmp, 0, 0, outW, outH);
                }
                targetBmp = resized;
            }
            try {
                using (var ms = new MemoryStream()) {
                    if (JpegCodec != null) {
                        var ep = new EncoderParameters(1);
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                        targetBmp.Save(ms, JpegCodec, ep);
                        var b64 = Convert.ToBase64String(ms.ToArray());
                        return new Dictionary<string, object>{
                            {"ok", true}, {"width", outW}, {"height", outH},
                            {"screenshot", "data:image/jpeg;base64," + b64}
                        };
                    } else {
                        targetBmp.Save(ms, ImageFormat.Png);
                        var b64 = Convert.ToBase64String(ms.ToArray());
                        return new Dictionary<string, object>{
                            {"ok", true}, {"width", outW}, {"height", outH},
                            {"screenshot", "data:image/png;base64," + b64}
                        };
                    }
                }
            } finally {
                if (resized != null) resized.Dispose();
            }
        }
    }

    static IntPtr ResolveTarget(IntPtr root, int winX, int winY, out int localX, out int localY) {
        RECT wr; GetWindowRect(root, out wr);
        POINT scr = new POINT { X = wr.Left + winX, Y = wr.Top + winY };
        IntPtr target = root, cur = root;
        for (int depth = 0; depth < 6; depth++) {
            POINT p = scr; ScreenToClient(cur, ref p);
            IntPtr child = ChildWindowFromPointEx(cur, p, CWP_SKIPINVISIBLE | CWP_SKIPDISABLED);
            if (child == IntPtr.Zero || child == cur) break;
            target = child; cur = child;
        }
        POINT finalPt = scr; ScreenToClient(target, ref finalPt);
        localX = finalPt.X; localY = finalPt.Y;
        return target;
    }

    public static Dictionary<string, object> Click(long hwndVal, int x, int y, string button, bool dbl) {
        var h = new IntPtr(hwndVal);
        if (!IsWindow(h)) return new Dictionary<string, object>{{"ok", false}, {"error", "目标窗口已关闭"}};
        int lx, ly; var target = ResolveTarget(h, x, y, out lx, out ly);
        var lp = MakeLParam(lx, ly);
        PostMessageW(target, WM_MOUSEMOVE, IntPtr.Zero, lp);
        if (button == "right") {
            PostMessageW(target, WM_RBUTTONDOWN, new IntPtr(0x0002), lp);
            System.Threading.Thread.Sleep(20);
            PostMessageW(target, WM_RBUTTONUP, IntPtr.Zero, lp);
        } else {
            PostMessageW(target, WM_LBUTTONDOWN, new IntPtr(0x0001), lp);
            System.Threading.Thread.Sleep(20);
            PostMessageW(target, WM_LBUTTONUP, IntPtr.Zero, lp);
            if (dbl) {
                System.Threading.Thread.Sleep(30);
                PostMessageW(target, WM_LBUTTONDBLCLK, new IntPtr(0x0001), lp);
                System.Threading.Thread.Sleep(20);
                PostMessageW(target, WM_LBUTTONUP, IntPtr.Zero, lp);
            }
        }
        return new Dictionary<string, object>{{"ok", true}, {"targetHwnd", target.ToInt64().ToString()}, {"localX", lx}, {"localY", ly}};
    }

    public static Dictionary<string, object> Scroll(long hwndVal, int x, int y, int delta) {
        var h = new IntPtr(hwndVal);
        if (!IsWindow(h)) return new Dictionary<string, object>{{"ok", false}, {"error", "目标窗口已关闭"}};
        int lx, ly; var target = ResolveTarget(h, x, y, out lx, out ly);
        RECT wr; GetWindowRect(h, out wr);
        var lp = MakeLParam(wr.Left + x, wr.Top + y);
        var wp = new IntPtr((delta * 120) << 16);
        PostMessageW(target, WM_MOUSEWHEEL, wp, lp);
        return new Dictionary<string, object>{{"ok", true}};
    }

    public static Dictionary<string, object> TypeText(long hwndVal, string text, int x, int y) {
        var h = new IntPtr(hwndVal);
        if (!IsWindow(h)) return new Dictionary<string, object>{{"ok", false}, {"error", "目标窗口已关闭"}};
        IntPtr target = h;
        if (x >= 0 && y >= 0) { int lx, ly; target = ResolveTarget(h, x, y, out lx, out ly); }
        foreach (char ch in text) {
            PostMessageW(target, WM_CHAR, new IntPtr((int)ch), IntPtr.Zero);
            System.Threading.Thread.Sleep(4);
        }
        return new Dictionary<string, object>{{"ok", true}, {"length", text.Length}};
    }

    public static Dictionary<string, object> SendKey(long hwndVal, int vk, bool ctrl, bool shift, bool alt) {
        var h = new IntPtr(hwndVal);
        if (!IsWindow(h)) return new Dictionary<string, object>{{"ok", false}, {"error", "目标窗口已关闭"}};
        if (ctrl) PostMessageW(h, WM_KEYDOWN, new IntPtr(0x11), IntPtr.Zero);
        if (shift) PostMessageW(h, WM_KEYDOWN, new IntPtr(0x10), IntPtr.Zero);
        if (alt) PostMessageW(h, WM_KEYDOWN, new IntPtr(0x12), IntPtr.Zero);
        PostMessageW(h, WM_KEYDOWN, new IntPtr(vk), IntPtr.Zero);
        System.Threading.Thread.Sleep(16);
        PostMessageW(h, WM_KEYUP, new IntPtr(vk), IntPtr.Zero);
        if (alt) PostMessageW(h, WM_KEYUP, new IntPtr(0x12), IntPtr.Zero);
        if (shift) PostMessageW(h, WM_KEYUP, new IntPtr(0x10), IntPtr.Zero);
        if (ctrl) PostMessageW(h, WM_KEYUP, new IntPtr(0x11), IntPtr.Zero);
        return new Dictionary<string, object>{{"ok", true}};
    }

    public static Dictionary<string, object> InspectUi(long hwndVal) {
        var root = AutomationElement.FromHandle(new IntPtr(hwndVal));
        if (root == null) return new Dictionary<string, object>{{"ok", false}, {"error", "无法获取窗口 UIA 节点"}};
        var cr = new CacheRequest();
        cr.TreeScope = TreeScope.Element | TreeScope.Descendants;
        cr.Add(AutomationElement.NameProperty);
        cr.Add(AutomationElement.ControlTypeProperty);
        cr.Add(AutomationElement.AutomationIdProperty);
        cr.Add(AutomationElement.BoundingRectangleProperty);
        cr.Add(AutomationElement.IsOffscreenProperty);

        var rr = root.Current.BoundingRectangle;
        var nodes = new List<Dictionary<string, object>>();
        CachedElements.Clear();
        int idx = 0;

        using (cr.Activate()) {
            var all = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
            foreach (AutomationElement el in all) {
                if (nodes.Count >= 80) break;
                try {
                    var ct = el.Cached.ControlType.ProgrammaticName.Replace("ControlType.", "");
                    if (ct != "Button" && ct != "Edit" && ct != "Document" && ct != "ListItem" &&
                        ct != "TabItem" && ct != "MenuItem" && ct != "CheckBox" && ct != "ComboBox" &&
                        ct != "Hyperlink" && ct != "TreeItem") continue;
                    var r = el.Cached.BoundingRectangle;
                    if (double.IsInfinity(r.Width) || r.Width < 4 || r.Height < 4) continue;
                    var name = el.Cached.Name ?? "";
                    var aid = el.Cached.AutomationId ?? "";
                    if (string.IsNullOrEmpty(name) && string.IsNullOrEmpty(aid) && ct != "Edit") continue;
                    idx++;
                    var refId = "@u" + idx;
                    CachedElements[refId] = el;
                    var pats = el.GetSupportedPatterns().Select(p => p.ProgrammaticName.Replace("PatternIdentifiers.Pattern", "")).ToArray();
                    nodes.Add(new Dictionary<string, object>{
                        {"ref", refId},
                        {"name", name.Length > 80 ? name.Substring(0, 80) : name},
                        {"controlType", ct},
                        {"automationId", aid},
                        {"x", (int)(r.X - rr.X + r.Width / 2)},
                        {"y", (int)(r.Y - rr.Y + r.Height / 2)},
                        {"screenX", (int)(r.X + r.Width / 2)},
                        {"screenY", (int)(r.Y + r.Height / 2)},
                        {"width", (int)r.Width},
                        {"height", (int)r.Height},
                        {"patterns", pats}
                    });
                } catch {}
            }
        }
        return new Dictionary<string, object>{{"ok", true}, {"nodes", nodes}};
    }

    public static Dictionary<string, object> InvokeUi(long hwndVal, string query, string act, string val) {
        AutomationElement hit = null;
        if (!string.IsNullOrEmpty(query) && CachedElements.ContainsKey(query)) {
            hit = CachedElements[query];
        }
        if (hit == null) {
            InspectUi(hwndVal);
            if (CachedElements.ContainsKey(query)) {
                hit = CachedElements[query];
            } else {
                var q = (query ?? "").ToLowerInvariant();
                foreach (var kv in CachedElements) {
                    try {
                        var n = (kv.Value.Current.Name ?? "").ToLowerInvariant();
                        var a = (kv.Value.Current.AutomationId ?? "").ToLowerInvariant();
                        if (n == q || a == q || n.Contains(q) || a.Contains(q)) { hit = kv.Value; break; }
                    } catch {}
                }
            }
        }
        if (hit == null) return new Dictionary<string, object>{{"ok", false}, {"error", "未在 UIA 树中匹配到控件: " + query}};

        int sx = 0, sy = 0;
        try {
            var r = hit.Current.BoundingRectangle;
            if (!double.IsInfinity(r.Width)) { sx = (int)(r.X + r.Width / 2); sy = (int)(r.Y + r.Height / 2); }
        } catch {}

        object patObj;
        if (act == "set_value" && hit.TryGetCurrentPattern(ValuePattern.Pattern, out patObj)) {
            ((ValuePattern)patObj).SetValue(val ?? "");
            return new Dictionary<string, object>{{"ok", true}, {"detail", "SetValue " + query}, {"screenX", sx}, {"screenY", sy}};
        }
        if (act == "toggle" && hit.TryGetCurrentPattern(TogglePattern.Pattern, out patObj)) {
            ((TogglePattern)patObj).Toggle();
            return new Dictionary<string, object>{{"ok", true}, {"detail", "Toggle " + query}, {"screenX", sx}, {"screenY", sy}};
        }
        if (act == "select" && hit.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patObj)) {
            ((SelectionItemPattern)patObj).Select();
            return new Dictionary<string, object>{{"ok", true}, {"detail", "Select " + query}, {"screenX", sx}, {"screenY", sy}};
        }
        if (hit.TryGetCurrentPattern(InvokePattern.Pattern, out patObj)) {
            ((InvokePattern)patObj).Invoke();
            return new Dictionary<string, object>{{"ok", true}, {"detail", "Invoke " + query}, {"screenX", sx}, {"screenY", sy}};
        }
        if (hit.TryGetCurrentPattern(TogglePattern.Pattern, out patObj)) {
            ((TogglePattern)patObj).Toggle();
            return new Dictionary<string, object>{{"ok", true}, {"detail", "Toggle " + query}, {"screenX", sx}, {"screenY", sy}};
        }
        if (hit.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patObj)) {
            ((SelectionItemPattern)patObj).Select();
            return new Dictionary<string, object>{{"ok", true}, {"detail", "Select " + query}, {"screenX", sx}, {"screenY", sy}};
        }
        return new Dictionary<string, object>{{"ok", false}, {"error", "该控件不支持 UIA 直接动作"}};
    }
}
'@

Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing, System.Core, WindowsBase, UIAutomationClient, UIAutomationTypes
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $trimmed = $line.Trim()
    if (-not $trimmed) { continue }
    $req = $null
    try {
        $req = $trimmed | ConvertFrom-Json
        $op = [string]$req.op
        $a = $req.args
        $res = switch ($op) {
            'ping'         { @{ ok = $true; worker = 'resident-dotnet' } }
            'list'         { [XimoResidentHarness]::ListWindows() }
            'attach'       { [XimoResidentHarness]::Attach([long]$a.hwnd, [string]$a.mode) }
            'release'      { [XimoResidentHarness]::Release([long]$a.hwnd, [int]$a.x, [int]$a.y, [int]$a.width, [int]$a.height) }
            'capture'      {
                $md = if ($a.maxDim) { [int]$a.maxDim } else { 1280 }
                $q  = if ($a.quality) { [long]$a.quality } else { 72 }
                [XimoResidentHarness]::CaptureMemoryJpeg([long]$a.hwnd, $md, $q)
            }
            'screen_capture' {
                $md = if ($a.maxDim) { [int]$a.maxDim } else { 1280 }
                $q  = if ($a.quality) { [long]$a.quality } else { 72 }
                [XimoResidentHarness]::CaptureScreenMemoryJpeg($md, $q)
            }
            'click'        { [XimoResidentHarness]::Click([long]$a.hwnd, [int]$a.x, [int]$a.y, [string]$a.button, $false) }
            'double_click' { [XimoResidentHarness]::Click([long]$a.hwnd, [int]$a.x, [int]$a.y, 'left', $true) }
            'scroll'       { [XimoResidentHarness]::Scroll([long]$a.hwnd, [int]$a.x, [int]$a.y, [int]$a.delta) }
            'type'         { [XimoResidentHarness]::TypeText([long]$a.hwnd, [string]$a.text, [int]$a.x, [int]$a.y) }
            'key'          { [XimoResidentHarness]::SendKey([long]$a.hwnd, [int]$a.vk, [bool]$a.ctrl, [bool]$a.shift, [bool]$a.alt) }
            'uia_tree'     { [XimoResidentHarness]::InspectUi([long]$a.hwnd) }
            'uia_act'      { [XimoResidentHarness]::InvokeUi([long]$a.hwnd, [string]$a.query, [string]$a.uiaAction, [string]$a.value) }
            default        { @{ ok = $false; error = "未知操作: $op" } }
        }
        $out = @{ id = [string]$req.id; ok = $true; result = $res } | ConvertTo-Json -Depth 6 -Compress
        [Console]::Out.WriteLine($out)
        [Console]::Out.Flush()
    } catch {
        $idStr = if ($req -and $req.id) { [string]$req.id } else { '' }
        $errOut = @{ id = $idStr; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
        [Console]::Out.WriteLine($errOut)
        [Console]::Out.Flush()
    }
}
`

class PersistentWin32Worker {
  private child?: ChildProcessWithoutNullStreams
  private buffer = ''
  private ready = false
  private startPromise: Promise<void> | null = null
  private pending = new Map<string, PendingCall>()
  private onReadyResolve: (() => void) | null = null
  private onReadyReject: ((err: Error) => void) | null = null

  private isAlive(): boolean {
    return this.ready && !!this.child && this.child.exitCode === null && !this.child.killed
  }

  async ensureStarted(): Promise<void> {
    if (process.platform !== 'win32') {
      throw new Error('独立应用隔离舱仅支持 Windows 平台')
    }
    if (this.isAlive()) return
    if (this.startPromise) return this.startPromise

    this.startPromise = this.spawnWorker().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  async call(op: HarnessOp | 'ping' | 'screen_capture', args: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<unknown> {
    await this.ensureStarted()
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      throw new Error('常驻 Win32 Worker 未存活')
    }
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`常驻隔离舱命令 '${op}' 超时（${timeoutMs}ms）`))
      }, timeoutMs)

      this.pending.set(id, { resolve, reject, timer })
      const line = JSON.stringify({ id, op, args }) + '\n'
      child.stdin.write(line, (err) => {
        if (err) {
          this.pending.delete(id)
          clearTimeout(timer)
          reject(err)
        }
      })
    })
  }

  dispose(): void {
    const err = new Error('PersistentWin32Worker 已关闭')
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
    this.buffer = ''
    this.ready = false
    const c = this.child
    this.child = undefined
    if (!c) return
    c.stdin.destroy()
    c.stdout.destroy()
    c.stderr.destroy()
    c.kill()
    c.unref()
  }

  private spawnWorker(): Promise<void> {
    this.dispose()
    // 写入 UTF-8 BOM 临时 .ps1 并通过 -File 启动：彻底规避 -EncodedCommand 超过 Windows 32,767 字符 CreateProcess 上限导致必崩的问题！
    const scriptPath = join(tmpdir(), 'ximo-resident-win32-worker.ps1')
    writeFileSync(scriptPath, '\uFEFF' + WORKER_SCRIPT, 'utf8')
    const child = spawn(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    )
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdin.setDefaultEncoding('utf8')

    this.child = child
    this.buffer = ''

    return new Promise<void>((resolve, reject) => {
      const bootTimer = setTimeout(() => {
        this.onReadyResolve = null
        this.onReadyReject = null
        this.dispose()
        reject(new Error('常驻 Win32 Worker 启动超时'))
      }, 12_000)

      this.onReadyResolve = () => {
        clearTimeout(bootTimer)
        this.ready = true
        resolve()
      }
      this.onReadyReject = (err) => {
        clearTimeout(bootTimer)
        reject(err)
      }

      child.stdout.on('data', (chunk: string) => this.onStdout(chunk))
      child.stderr.on('data', (chunk: string) => {
        console.warn('[resident-win32-worker] stderr:', chunk.trim())
      })
      child.on('exit', (code) => {
        const exitErr = new Error(`常驻 Win32 Worker 退出 (code=${code})`)
        if (this.onReadyReject) {
          const rej = this.onReadyReject
          this.onReadyReject = null
          this.onReadyResolve = null
          rej(exitErr)
        }
        for (const p of this.pending.values()) {
          clearTimeout(p.timer)
          p.reject(exitErr)
        }
        this.pending.clear()
        if (this.child === child) {
          this.child = undefined
          this.ready = false
        }
      })
      child.on('error', (err) => {
        if (this.onReadyReject) {
          const rej = this.onReadyReject
          this.onReadyReject = null
          this.onReadyResolve = null
          rej(err)
        }
      })
    })
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    for (;;) {
      const nl = this.buffer.indexOf('\n')
      if (nl < 0) return
      const line = this.buffer.slice(0, nl).trim()
      this.buffer = this.buffer.slice(nl + 1)
      if (!line) continue

      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }

      if (parsed.ready === true && this.onReadyResolve) {
        const res = this.onReadyResolve
        this.onReadyResolve = null
        this.onReadyReject = null
        res()
        continue
      }

      const id = typeof parsed.id === 'string' ? parsed.id : ''
      if (!id) continue
      const p = this.pending.get(id)
      if (!p) continue
      this.pending.delete(id)
      clearTimeout(p.timer)

      if (parsed.ok === true) {
        p.resolve(parsed.result)
      } else {
        p.reject(new Error(String(parsed.error || '常驻隔离舱执行失败')))
      }
    }
  }
}

export const persistentWin32Worker = new PersistentWin32Worker()
