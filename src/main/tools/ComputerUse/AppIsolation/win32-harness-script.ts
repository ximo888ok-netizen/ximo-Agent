/**
 * win32-harness-script — Windows 独立应用隔离舱底层 Win32 + DWM + UIA 脚本构造器
 *
 * 全程强制 UTF-8（[Console]::OutputEncoding = UTF8 + CharSet.Unicode），杜绝中文窗口标题乱码：
 * - list:     枚举可见顶层软件窗口（自动排除 XimoAgent 自身）
 * - attach:   记录原始 RECT → 若最小化则 SW_SHOWNOACTIVATE 恢复（不抢焦点）→ 后台置底或离屏停放
 * - release:  按保存的原始 RECT 归还原位
 * - capture:  PrintWindow(PW_RENDERFULLCONTENT=2) 单独截取该软件画面，被其他窗口遮挡也可清晰渲染
 * - click / double_click / scroll: PostMessageW 向目标窗口/子控件投递窗口相对坐标消息（不移动物理鼠标）
 * - type / key: PostMessageW 投递 WM_CHAR（直通中文 Unicode，不占剪贴板）与 WM_KEYDOWN/UP
 * - uia_tree / uia_act: System.Windows.Automation 后台枚举与静默调用 Invoke/Value/Toggle/SelectionItem
 */

export type HarnessOp =
  | 'list'
  | 'attach'
  | 'release'
  | 'capture'
  | 'click'
  | 'double_click'
  | 'scroll'
  | 'type'
  | 'key'
  | 'uia_tree'
  | 'uia_act'

const WIN32_CS = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class XimoAppHarness {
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
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT pt);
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
            if (IgnoredClasses.Contains(clsSb.ToString().Trim())) return true;

            bool isMin = IsIconic(h);
            int cloaked = 0;
            if (!isMin && DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;

            uint pid; GetWindowThreadProcessId(h, out pid);
            string app = "";
            try { app = Process.GetProcessById((int)pid).ProcessName; } catch {}
            if (!string.IsNullOrEmpty(app) && IgnoredProcesses.Contains(app)) return true;

            RECT r; GetWindowRect(h, out r);
            int w = r.Right - r.Left, ht = r.Bottom - r.Top;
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
            System.Threading.Thread.Sleep(180);
        }
        RECT orig; GetWindowRect(h, out orig);
        int w = Math.Max(320, orig.Right - orig.Left);
        int ht = Math.Max(240, orig.Bottom - orig.Top);
        if (mode == "offscreen-park") {
            int scrW = Math.Max(1920, GetSystemMetrics(78)); // SM_CXVIRTUALSCREEN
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

    public static Dictionary<string, object> Capture(long hwndVal, string outPath) {
        var h = new IntPtr(hwndVal);
        if (!IsWindow(h)) return new Dictionary<string, object>{{"ok", false}, {"error", "目标窗口已关闭"}};
        if (IsIconic(h)) {
            ShowWindowAsync(h, SW_SHOWNOACTIVATE);
            SetWindowPos(h, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            System.Threading.Thread.Sleep(150);
        }
        RECT r; GetWindowRect(h, out r);
        int w = r.Right - r.Left, ht = r.Bottom - r.Top;
        if (w <= 0 || ht <= 0) return new Dictionary<string, object>{{"ok", false}, {"error", "窗口尺寸无效"}};
        using (var bmp = new Bitmap(w, ht, PixelFormat.Format32bppArgb)) {
            bool captured = false;
            using (var g = Graphics.FromImage(bmp)) {
                IntPtr hdc = g.GetHdc();
                captured = PrintWindow(h, hdc, 2); // PW_RENDERFULLCONTENT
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
            // 优先内存编码返回（零磁盘依赖，彻底杜绝目录未创建导致的「GDI+ 中发生一般性错误」）
            using (var ms = new MemoryStream()) {
                bmp.Save(ms, ImageFormat.Png);
                var bytes = ms.ToArray();
                try {
                    if (!string.IsNullOrEmpty(outPath)) {
                        var dir = Path.GetDirectoryName(outPath);
                        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                        File.WriteAllBytes(outPath, bytes);
                    }
                } catch {}
                var b64 = Convert.ToBase64String(bytes);
                return new Dictionary<string, object>{
                    {"ok", true}, {"width", w}, {"height", ht}, {"path", outPath},
                    {"screenshot", "data:image/png;base64," + b64}
                };
            }
        }
    }

    static IntPtr ResolveTarget(IntPtr root, int winX, int winY, out int localX, out int localY) {
        RECT wr; GetWindowRect(root, out wr);
        POINT scr = new POINT { X = wr.Left + winX, Y = wr.Top + winY };
        POINT cli = scr; ScreenToClient(root, ref cli);
        IntPtr target = root;
        IntPtr cur = root;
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
            System.Threading.Thread.Sleep(25);
            PostMessageW(target, WM_RBUTTONUP, IntPtr.Zero, lp);
        } else {
            PostMessageW(target, WM_LBUTTONDOWN, new IntPtr(0x0001), lp);
            System.Threading.Thread.Sleep(25);
            PostMessageW(target, WM_LBUTTONUP, IntPtr.Zero, lp);
            if (dbl) {
                System.Threading.Thread.Sleep(35);
                PostMessageW(target, WM_LBUTTONDBLCLK, new IntPtr(0x0001), lp);
                System.Threading.Thread.Sleep(25);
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
            System.Threading.Thread.Sleep(8);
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
        System.Threading.Thread.Sleep(20);
        PostMessageW(h, WM_KEYUP, new IntPtr(vk), IntPtr.Zero);
        if (alt) PostMessageW(h, WM_KEYUP, new IntPtr(0x12), IntPtr.Zero);
        if (shift) PostMessageW(h, WM_KEYUP, new IntPtr(0x10), IntPtr.Zero);
        if (ctrl) PostMessageW(h, WM_KEYUP, new IntPtr(0x11), IntPtr.Zero);
        return new Dictionary<string, object>{{"ok", true}};
    }
}
`

const UTF8_PRELUDE = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;'

/** 构造 UTF-8 安全的一次性 PowerShell 执行命令（参数走环境变量，免疫引号/中文转义坑） */
export function buildHarnessPsCommand(op: HarnessOp): string {
  const addWin32 = `${UTF8_PRELUDE} Add-Type -AssemblyName System.Drawing; try { Add-Type -TypeDefinition @'\n${WIN32_CS}\n'@ -ReferencedAssemblies System.Drawing -ErrorAction SilentlyContinue } catch {}`

  switch (op) {
    case 'list':
      return `${addWin32}; [XimoAppHarness]::ListWindows() | ConvertTo-Json -Depth 4 -Compress`
    case 'attach':
      return `${addWin32}; [XimoAppHarness]::Attach([long]$env:XH_HWND, $env:XH_MODE) | ConvertTo-Json -Compress`
    case 'release':
      return `${addWin32}; [XimoAppHarness]::Release([long]$env:XH_HWND, [int]$env:XH_X, [int]$env:XH_Y, [int]$env:XH_W, [int]$env:XH_H) | ConvertTo-Json -Compress`
    case 'capture':
      return `${addWin32}; [XimoAppHarness]::Capture([long]$env:XH_HWND, $env:XH_OUT) | ConvertTo-Json -Compress`
    case 'click':
      return `${addWin32}; [XimoAppHarness]::Click([long]$env:XH_HWND, [int]$env:XH_X, [int]$env:XH_Y, $env:XH_BTN, $false) | ConvertTo-Json -Compress`
    case 'double_click':
      return `${addWin32}; [XimoAppHarness]::Click([long]$env:XH_HWND, [int]$env:XH_X, [int]$env:XH_Y, 'left', $true) | ConvertTo-Json -Compress`
    case 'scroll':
      return `${addWin32}; [XimoAppHarness]::Scroll([long]$env:XH_HWND, [int]$env:XH_X, [int]$env:XH_Y, [int]$env:XH_DELTA) | ConvertTo-Json -Compress`
    case 'type':
      return `${addWin32}; $txt = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:XH_TEXT_B64)); [XimoAppHarness]::TypeText([long]$env:XH_HWND, $txt, [int]$env:XH_X, [int]$env:XH_Y) | ConvertTo-Json -Compress`
    case 'key':
      return `${addWin32}; [XimoAppHarness]::SendKey([long]$env:XH_HWND, [int]$env:XH_VK, ($env:XH_CTRL -eq '1'), ($env:XH_SHIFT -eq '1'), ($env:XH_ALT -eq '1')) | ConvertTo-Json -Compress`
    case 'uia_tree':
      return `${UTF8_PRELUDE} Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$env:XH_HWND)
if (-not $root) { @{ ok = $false; error = '无法获取窗口 UIA 节点' } | ConvertTo-Json -Compress; exit }
$rr = $root.Current.BoundingRectangle
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$nodes = @(); $idx = 0
foreach ($el in $all) {
  if ($nodes.Count -ge 60) { break }
  $ct = $el.Current.ControlType.ProgrammaticName -replace '^ControlType\\.',''
  if ($ct -notin @('Button','Edit','Document','ListItem','TabItem','MenuItem','CheckBox','ComboBox','Hyperlink','TreeItem')) { continue }
  $r = $el.Current.BoundingRectangle
  if ([double]::IsInfinity($r.Width) -or $r.Width -lt 4 -or $r.Height -lt 4) { continue }
  $name = [string]$el.Current.Name; $aid = [string]$el.Current.AutomationId
  if (-not $name -and -not $aid -and $ct -ne 'Edit') { continue }
  $idx++
  $pats = @($el.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName -replace 'PatternIdentifiers\\.Pattern$','' })
  $nodes += @{ ref = "@u$idx"; name = $name.Substring(0, [Math]::Min($name.Length, 80)); controlType = $ct; automationId = $aid; x = [int]($r.X - $rr.X + $r.Width/2); y = [int]($r.Y - $rr.Y + $r.Height/2); width = [int]$r.Width; height = [int]$r.Height; patterns = $pats }
}
@{ ok = $true; nodes = $nodes } | ConvertTo-Json -Depth 5 -Compress`
    case 'uia_act':
      return `${UTF8_PRELUDE} Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$env:XH_HWND)
if (-not $root) { @{ ok = $false; error = '目标窗口无效' } | ConvertTo-Json -Compress; exit }
$query = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:XH_QUERY_B64))
$val = if ($env:XH_VAL_B64) { [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:XH_VAL_B64)) } else { '' }
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$hit = $null
foreach ($el in $all) {
  if (($el.Current.Name -and $el.Current.Name -like "*$query*") -or ($el.Current.AutomationId -and $el.Current.AutomationId -eq $query)) { $hit = $el; break }
}
if (-not $hit) { @{ ok = $false; error = "未找到匹配 UIA 控件: $query" } | ConvertTo-Json -Compress; exit }
$act = $env:XH_ACT
if ($act -eq 'set_value') {
  $p = $hit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $p.SetValue($val)
  @{ ok = $true; detail = "ValuePattern.SetValue($($hit.Current.Name))" } | ConvertTo-Json -Compress
} elseif ($act -eq 'toggle') {
  $p = $hit.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); $p.Toggle()
  @{ ok = $true; detail = "TogglePattern.Toggle($($hit.Current.Name))" } | ConvertTo-Json -Compress
} elseif ($act -eq 'select') {
  $p = $hit.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern); $p.Select()
  @{ ok = $true; detail = "SelectionItemPattern.Select($($hit.Current.Name))" } | ConvertTo-Json -Compress
} else {
  $p = $hit.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $p.Invoke()
  @{ ok = $true; detail = "InvokePattern.Invoke($($hit.Current.Name))" } | ConvertTo-Json -Compress
}`
  }
}

/** 将人类可读按键字符串解析为 Win32 VK 码 + 修饰键 */
export function parseWin32KeySpec(raw: string): { vk: number; ctrl: boolean; shift: boolean; alt: boolean } | null {
  const parts = raw.split('+').map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) return null
  let ctrl = false
  let shift = false
  let alt = false
  let mainKey = ''
  for (const p of parts) {
    const low = p.toLowerCase()
    if (low === 'ctrl' || low === 'control') ctrl = true
    else if (low === 'shift') shift = true
    else if (low === 'alt') alt = true
    else mainKey = low
  }
  if (!mainKey) return null
  const SPECIAL: Record<string, number> = {
    enter: 0x0d, return: 0x0d, tab: 0x09, escape: 0x1b, esc: 0x1b,
    backspace: 0x08, space: 0x20, delete: 0x2e, del: 0x2e,
    left: 0x25, up: 0x26, right: 0x27, down: 0x28,
    home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  }
  if (SPECIAL[mainKey]) return { vk: SPECIAL[mainKey], ctrl, shift, alt }
  if (/^f([1-9]|1[0-2])$/.test(mainKey)) {
    return { vk: 0x6f + Number(mainKey.slice(1)), ctrl, shift, alt }
  }
  if (mainKey.length === 1) {
    const ch = mainKey.toUpperCase().charCodeAt(0)
    if ((ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x5a)) {
      return { vk: ch, ctrl, shift, alt }
    }
  }
  return null
}
