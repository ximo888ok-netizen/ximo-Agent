//! Fast in-memory JPEG screen & isolated-window capture (windows-rs 0.62.2 verified).
//!
//! - Foreground desktop: BitBlt fast capture -> bilinear downscale -> WIC 24-bit BGR JPEG (quality 70)
//!   + sub-millisecond 64x36 luma frame-change gating (threshold = 1.5), zero disk I/O.
//! - Isolated window: `PrintWindow(PW_RENDERFULLCONTENT)` directly to memory WIC JPEG,
//!   works even when completely occluded behind other windows and draws no yellow WGC border.

use std::mem::ManuallyDrop;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use windows::Win32::Foundation::{HGLOBAL, HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC,
    DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SRCCOPY, SelectObject,
};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR,
    IWICBitmapFrameEncode, IWICImagingFactory, WICBitmapEncoderNoCache,
};
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::System::Com::StructuredStorage::{
    CreateStreamOnHGlobal, IPropertyBag2, PROPBAG2,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CoCreateInstance, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
};
use windows::Win32::System::Variant::{VARIANT, VARIANT_0, VARIANT_0_0, VARIANT_0_0_0, VT_R4};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, GetWindowRect, HWND_BOTTOM, IsIconic, IsWindow, SM_CXSCREEN, SM_CYSCREEN,
    SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos, ShowWindowAsync,
};
use windows::core::{GUID, PWSTR, w};

const PW_RENDERFULLCONTENT: u32 = 2;
const CHANGE_THRESHOLD: f64 = 1.5;

pub struct CapturedFrame {
    pub width: u32,
    pub height: u32,
    pub source_width: u32,
    pub source_height: u32,
    pub jpeg_b64: String,
    pub diff_score: f64,
    pub unchanged: bool,
}

pub struct CaptureState {
    wic: IWICImagingFactory,
    last_thumb: Option<Vec<u8>>,
}

impl CaptureState {
    pub fn new() -> Result<Self, String> {
        let wic: IWICImagingFactory =
            unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }
                .map_err(|e| format!("WIC factory init: {e}"))?;
        Ok(Self {
            wic,
            last_thumb: None,
        })
    }

    /// Capture primary desktop directly into memory-encoded JPEG (max edge <= max_dim).
    pub fn capture_screen(&mut self, max_dim: u32, quality: f32) -> Result<CapturedFrame, String> {
        unsafe {
            let w = GetSystemMetrics(SM_CXSCREEN).max(1) as u32;
            let h = GetSystemMetrics(SM_CYSCREEN).max(1) as u32;
            let hdc_screen = GetDC(None);
            if hdc_screen.is_invalid() {
                return Err("GetDC(screen) failed".into());
            }
            let bgra = grab_hdc_bgra(hdc_screen, w, h, |mem_dc| {
                BitBlt(mem_dc, 0, 0, w as i32, h as i32, Some(hdc_screen), 0, 0, SRCCOPY)
                    .map_err(|e| format!("BitBlt failed: {e}"))
            });
            let _ = ReleaseDC(None, hdc_screen);
            let bgra = bgra?;
            self.encode_and_diff(&bgra, w, h, max_dim, quality)
        }
    }

    /// Capture a single window via `PrintWindow(PW_RENDERFULLCONTENT)` without stealing focus
    /// and without drawing a Windows Graphics Capture yellow border.
    pub fn capture_window(
        &mut self,
        hwnd_val: isize,
        max_dim: u32,
        quality: f32,
    ) -> Result<CapturedFrame, String> {
        let hwnd = HWND(hwnd_val as *mut _);
        unsafe {
            if !IsWindow(Some(hwnd)).as_bool() {
                return Err("目标窗口已关闭".into());
            }
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindowAsync(hwnd, SW_SHOWNOACTIVATE);
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_BOTTOM),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                std::thread::sleep(std::time::Duration::from_millis(120));
            }
            let mut r = RECT::default();
            GetWindowRect(hwnd, &mut r).map_err(|e| format!("GetWindowRect: {e}"))?;
            let w = (r.right - r.left).max(0) as u32;
            let h = (r.bottom - r.top).max(0) as u32;
            if w == 0 || h == 0 {
                return Err("窗口尺寸无效".into());
            }
            let hdc_screen = GetDC(None);
            let bgra = grab_hdc_bgra(hdc_screen, w, h, |mem_dc| {
                let ok = PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool()
                    || PrintWindow(hwnd, mem_dc, PRINT_WINDOW_FLAGS(0)).as_bool();
                if !ok {
                    return Err("PrintWindow 捕获失败".into());
                }
                Ok(())
            });
            let _ = ReleaseDC(None, hdc_screen);
            let bgra = bgra?;
            self.encode_and_diff(&bgra, w, h, max_dim, quality)
        }
    }

    fn encode_and_diff(
        &mut self,
        bgra: &[u8],
        w: u32,
        h: u32,
        max_dim: u32,
        quality: f32,
    ) -> Result<CapturedFrame, String> {
        let thumb = sample_luma_grid(bgra, w, h);
        let diff_score = match &self.last_thumb {
            Some(prev) if prev.len() == thumb.len() => {
                let sum: u64 = prev
                    .iter()
                    .zip(thumb.iter())
                    .map(|(&a, &b)| a.abs_diff(b) as u64)
                    .sum();
                sum as f64 / thumb.len().max(1) as f64
            }
            _ => 255.0,
        };
        let unchanged = diff_score < CHANGE_THRESHOLD;
        self.last_thumb = Some(thumb);

        let (out_w, out_h) = fit_dimensions(w, h, max_dim);
        let (stride, bgr24) = downscale_bgra_to_bgr24(bgra, w, h, out_w, out_h);
        let jpeg = self.encode_bgr24_jpeg(&bgr24, out_w, out_h, stride, quality)?;
        Ok(CapturedFrame {
            width: out_w,
            height: out_h,
            source_width: w,
            source_height: h,
            jpeg_b64: format!("data:image/jpeg;base64,{}", B64.encode(&jpeg)),
            diff_score: (diff_score * 100.0).round() / 100.0,
            unchanged,
        })
    }

    fn encode_bgr24_jpeg(
        &self,
        bgr24: &[u8],
        width: u32,
        height: u32,
        stride: u32,
        quality: f32,
    ) -> Result<Vec<u8>, String> {
        unsafe {
            let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)
                .map_err(|e| format!("WIC stream: {e}"))?;
            let encoder = self
                .wic
                .CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())
                .map_err(|e| format!("WIC encoder: {e}"))?;
            encoder
                .Initialize(&stream, WICBitmapEncoderNoCache)
                .map_err(|e| format!("WIC init: {e}"))?;

            let mut frame: Option<IWICBitmapFrameEncode> = None;
            let mut props: Option<IPropertyBag2> = None;
            encoder
                .CreateNewFrame(&mut frame, &mut props)
                .map_err(|e| format!("WIC frame: {e}"))?;
            let frame = frame.ok_or("WIC frame missing")?;

            if let Some(props) = &props {
                let name = w!("ImageQuality");
                let bag = PROPBAG2 {
                    pstrName: PWSTR(name.as_ptr() as *mut u16),
                    ..Default::default()
                };
                let value = VARIANT {
                    Anonymous: VARIANT_0 {
                        Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                            vt: VT_R4,
                            Anonymous: VARIANT_0_0_0 {
                                fltVal: quality.clamp(0.3, 0.95),
                            },
                            ..Default::default()
                        }),
                    },
                };
                let _ = props.Write(1, &bag, &value);
            }
            frame
                .Initialize(props.as_ref())
                .map_err(|e| format!("WIC frame init: {e}"))?;
            frame
                .SetSize(width, height)
                .map_err(|e| format!("WIC setSize: {e}"))?;
            let mut format: GUID = GUID_WICPixelFormat24bppBGR;
            frame
                .SetPixelFormat(&mut format)
                .map_err(|e| format!("WIC setPixelFormat: {e}"))?;
            frame
                .WritePixels(height, stride, bgr24)
                .map_err(|e| format!("WIC writePixels: {e}"))?;
            frame.Commit().map_err(|e| format!("WIC frame commit: {e}"))?;
            encoder.Commit().map_err(|e| format!("WIC commit: {e}"))?;

            let mut stat = STATSTG::default();
            stream
                .Stat(&mut stat, STATFLAG_NONAME)
                .map_err(|e| format!("IStream stat: {e}"))?;
            let len = usize::try_from(stat.cbSize).map_err(|_| "JPEG too large")?;
            stream
                .Seek(0, STREAM_SEEK_SET, None)
                .map_err(|e| format!("IStream seek: {e}"))?;
            let mut out = vec![0u8; len];
            let mut read = 0u32;
            stream
                .Read(out.as_mut_ptr().cast(), len as u32, Some(&mut read))
                .ok()
                .map_err(|e| format!("IStream read: {e}"))?;
            out.truncate(read as usize);
            Ok(out)
        }
    }
}

fn fit_dimensions(w: u32, h: u32, max_dim: u32) -> (u32, u32) {
    if max_dim == 0 || (w <= max_dim && h <= max_dim) {
        return (w.max(1), h.max(1));
    }
    let scale = max_dim as f64 / w.max(h) as f64;
    (
        ((w as f64 * scale).round() as u32).max(1),
        ((h as f64 * scale).round() as u32).max(1),
    )
}

/// Fast downscale + BGRA -> 4-byte-aligned 24-bit BGR row buffer for WIC JPEG.
fn downscale_bgra_to_bgr24(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
) -> (u32, Vec<u8>) {
    let stride = (dst_w * 3).div_ceil(4) * 4;
    let mut out = vec![0u8; (stride * dst_h) as usize];
    for dy in 0..dst_h {
        let sy = ((dy as u64 * src_h as u64) / dst_h as u64).min(src_h.saturating_sub(1) as u64) as usize;
        let dst_row = (dy * stride) as usize;
        let src_row = sy * src_w as usize * 4;
        for dx in 0..dst_w {
            let sx = ((dx as u64 * src_w as u64) / dst_w as u64).min(src_w.saturating_sub(1) as u64) as usize;
            let si = src_row + sx * 4;
            let di = dst_row + (dx as usize) * 3;
            if si + 2 < bgra.len() && di + 2 < out.len() {
                out[di] = bgra[si];
                out[di + 1] = bgra[si + 1];
                out[di + 2] = bgra[si + 2];
            }
        }
    }
    (stride, out)
}

fn sample_luma_grid(bgra: &[u8], w: u32, h: u32) -> Vec<u8> {
    let gw = 64u32;
    let gh = 36u32;
    let mut out = Vec::with_capacity((gw * gh) as usize);
    for gy in 0..gh {
        let y = ((gy as u64 * h as u64) / gh as u64).min(h.saturating_sub(1) as u64) as usize;
        for gx in 0..gw {
            let x = ((gx as u64 * w as u64) / gw as u64).min(w.saturating_sub(1) as u64) as usize;
            let idx = (y * w as usize + x) * 4;
            if idx + 2 < bgra.len() {
                let b = bgra[idx] as u32;
                let g = bgra[idx + 1] as u32;
                let r = bgra[idx + 2] as u32;
                out.push(((r * 77 + g * 150 + b * 29) >> 8) as u8);
            } else {
                out.push(0);
            }
        }
    }
    out
}

unsafe fn grab_hdc_bgra<F>(
    hdc_ref: windows::Win32::Graphics::Gdi::HDC,
    w: u32,
    h: u32,
    draw: F,
) -> Result<Vec<u8>, String>
where
    F: FnOnce(windows::Win32::Graphics::Gdi::HDC) -> Result<(), String>,
{
    let mem_dc = unsafe { CreateCompatibleDC(Some(hdc_ref)) };
    if mem_dc.is_invalid() {
        return Err("CreateCompatibleDC failed".into());
    }
    let bmp = unsafe { CreateCompatibleBitmap(hdc_ref, w as i32, h as i32) };
    if bmp.is_invalid() {
        let _ = unsafe { DeleteDC(mem_dc) };
        return Err("CreateCompatibleBitmap failed".into());
    }
    let old = unsafe { SelectObject(mem_dc, bmp.into()) };
    let draw_res = draw(mem_dc);

    let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };

    let lines = if draw_res.is_ok() {
        unsafe {
            GetDIBits(
                mem_dc,
                bmp,
                0,
                h,
                Some(pixels.as_mut_ptr() as *mut _),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        }
    } else {
        0
    };

    unsafe {
        SelectObject(mem_dc, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem_dc);
    }

    draw_res?;
    if lines == 0 {
        return Err("GetDIBits failed".into());
    }
    Ok(pixels)
}
