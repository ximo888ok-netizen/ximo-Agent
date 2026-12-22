---
name: Ximo-Agent Floating Sheet Studio
description: Arc/Linear-inspired local AI Agent desktop workbench — recessed low-saturation chassis, 14px floating Workstage Sheet with top specular highlight, 5-tile sidebar dock, and unified composer control instrument.
colors:
  accent-primary: "#2563eb"
  chassis-light: "#eaedf3"
  sheet-light: "#ffffff"
  surface-soft-light: "#f4f6f9"
  border-light: "#dce1ea"
  border-subtle-light: "#e6eaf1"
  ink-primary-light: "#11161f"
  ink-secondary-light: "#475569"
  ink-muted-light: "#64748b"
  chassis-dark: "#07090d"
  sheet-dark: "#11151d"
  surface-dark: "#171c26"
  elevated-dark: "#1e2431"
  ink-primary-dark: "#f1f5f9"
  ink-secondary-dark: "#94a3b8"
  ink-muted-dark: "#7c8b9e"
  state-success: "#10b981"
  state-warning: "#d97706"
  state-error: "#dc2626"
  state-info: "#2563eb"
typography:
  display:
    fontFamily: "Segoe UI, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: "32px"
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Segoe UI, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: "28px"
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Segoe UI, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "15.5px"
    fontWeight: 400
    lineHeight: "25px"
  body-sm:
    fontFamily: "Segoe UI, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "22px"
  body-user:
    fontFamily: "Segoe UI, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 400
    lineHeight: "23px"
  body-lg:
    fontFamily: "Segoe UI, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "17.5px"
    fontWeight: 400
    lineHeight: "28px"
  label:
    fontFamily: "Segoe UI, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 500
    lineHeight: "18px"
  telemetry:
    fontFamily: "Cascadia Mono, Consolas, SF Mono, ui-monospace, monospace"
    fontSize: "11.5px"
    fontWeight: 500
    lineHeight: "16px"
  micro:
    fontFamily: "Segoe UI Variable, HarmonyOS Sans SC, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "10px"
    fontWeight: 500
    lineHeight: "14px"
rounded:
  control: "6px"
  card: "8px"
  panel: "12px"
  sheet: "14px"
  window: "16px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent-primary}"
    textColor: "{colors.surface-white}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
  button-ink:
    backgroundColor: "{colors.ink-primary-light}"
    textColor: "{colors.surface-white}"
    rounded: "{rounded.card}"
    height: "32px"
    padding: "0 10px"
  chip-control:
    backgroundColor: "{colors.mineral-canvas-light}"
    textColor: "{colors.ink-secondary-light}"
    rounded: "{rounded.control}"
    padding: "2px 8px"
  composer-dock:
    backgroundColor: "{colors.surface-white}"
    textColor: "{colors.ink-primary-light}"
    rounded: "{rounded.panel}"
    padding: "14px 16px"
---

# Design System: Ximo-Agent Floating Sheet Studio

## Overview

**Creative North Star: "Arc / Linear Floating Sheet Studio"**

Ximo-Agent's desktop interface uses a tactile three-plane spatial hierarchy inspired by Arc and Linear: a recessed low-saturation application chassis (`--bg-chassis`) holds the embedded 42px title bar and borderless sidebar navigation, while the active conversation and auxiliary panels float inside crisp `14px` rounded Workstage Sheets (`.workstage-sheet`) with top specular highlights and multi-layer soft elevation.

Every visual element earns its place by signaling real operational state. User-customizable `--theme-color` is reserved strictly for active selection, the live execution route, and primary action triggers; semantic status colors (emerald running, amber awaiting/warning, crimson error) stay independent of the brand accent.

**Key Characteristics:**
- **Three-Plane Depth**: Recessed chassis (`#EAEDF3` light / `#07090D` dark) → Floating Workstage Sheet (`#FFFFFF` light / `#11151D` dark) → Elevated tactile `.composer-dock` & `.popover-menu` controls.
- **Compact 5-Tile Sidebar Dock**: Compresses Memory, Knowledge, MCP, Skills, and Agent System into a single 5-column icon dock, reclaiming ~200px of vertical height for actual tasks and projects. Legacy 254-role Expert Templates are folded into a quiet secondary link inside `AgentSystemPanel`.
- **Unified Composer Instrument**: Secondary toggles (Web Search, Long Task, Approval Level, Office Desktop/Browser/Computer Use) consolidate into `ComposerOptionsPopover` while Model + Reasoning sit in a single recessed right micro-tray.
- **Zero Decorative Clutter**: Zero neon halos (`shadow-glow`), zero ambient aurora orbs, zero idle voice-orb breathing halos, and zero one-sided bars on rounded cards.
- **On-Demand Translucency**: Opaque matte surfaces by default, shifting cleanly to calibrated frosted sheets + `.wallpaper-scrim` legibility backing only when `.has-wallpaper` is active.

## Colors

- **Light Mode (Mineral Daylight)**: Canvas `#F7F8FA`, Rail `#ECEFF4`, Surface `#FFFFFF`, Reading `#FAFBFD`, Borders `#DCE1EA` / `#E6EAF1`, Ink `#11161F` / `#475569` / `#64748B`.
- **Dark Mode (Obsidian Slate)**: Canvas `#0E1116`, Rail `#090C10`, Surface `#151921`, Elevated `#1A1F29`, Ink `#F1F5F9` / `#94A3B8` / `#7C8B9E`.
- **Accent Derivation**: `--theme-color` (default `#2563EB`) dynamically derives contrast-verified fill, ink, and focus-ring triplets via `src/renderer/src/lib/accent.ts` (WCAG AA ≥ 4.5:1 on text/fill, ≥ 3:1 on focus ring).
- **Semantic States**: Success `#10B981`, Warning `#D97706`, Error `#DC2626`, Info `#2563EB` (brightened one step in `.dark`).

## Typography

- **UI Sans**: `Segoe UI`, `Microsoft YaHei UI`, system sans — single workhorse family across headings, controls, navigation, and prose.
- **Monospace Telemetry**: `Cascadia Mono`, `Consolas`, `SF Mono` with `tabular-nums` strictly reserved for code, model tags, token counts, context percentages, elapsed times, and keyboard shortcuts.
- **Scale**: Fixed desktop scale (`11.5px` caption → `12.5px` xs → `13.5px` sm → `14.5px` base → `15.5px` body → `20px` title → `24–28px` display), paired with explicit line-heights.

## Layout

- **TitleBar**: `44px` compact single-row frameless header (`TitleBar.tsx`) with left segmented Work/+Code/Design switcher, centered live session status + mono model chip, and right 40px native window controls.
- **Sidebar Rail**: Default `232px` (resizable `180–480px`, auto-narrows below `1100px`), `.rail-surface` ground, high-contrast ink primary CTA (`.btn-ink`), clean section dividers, compact single-row footer (`用量` | `设置`).
- **Workstage**: Centered empty state (`max-w-2xl` left-aligned `ModeWelcome` + `GlobalChatInput`) that transitions seamlessly to full-height `Transcript` (`820px` reading column) + pinned bottom composer once messages exist.
- **Mode Sub-bars**: Unified `36px` (`h-9`) operational bars across Coding (`SessionBar`), Office, and Design modes.

## Elevation & Depth

- Elevation uses crisp `1px` borders plus restrained offset shadows (`--elev-1-shadow` through `--elev-4-shadow`); never stack wide colored glow halos under borders.
- `.wallpaper-scrim` activates only under `.has-wallpaper` so text maintains ≥ 4.5:1 readability over arbitrary user photos/videos.

## Shapes

- Strict 3-step radius scale: `6px` (`--radius-control`: buttons, chips, list rows, send trigger), `8px` (`--radius-card`: segmented trays, tool cards, message blocks), `12px` (`--radius-panel`: composer dock, modals, dropdowns). Window corners use `16px` (`0` when maximized).
- Never use one-sided colored bars on rounded cards; indicate running/error state with full-border tint + leading status icon or unboxed `.op-track` timeline rail.

## Components

- **Primary Action (`.btn-liquid`)**: Solid contrast-calibrated accent fill with subtle top inner hairline (`rgba(255,255,255,0.18)`), 180ms transition, zero candy gloss sweep.
- **Rail CTA (`.btn-ink`)**: Graphite `#11161F` in light mode / crisp `#F1F5F9` in dark mode so sidebar creation doesn't compete with the composer send trigger.
- **Control Chips (`.chip`)**: `6px` rounded neutral triggers (`24px` height rhythm), tinted with `--accent-DEFAULT` only when active.
- **Voice Trigger (`VoiceOrb`)**: `42px` quiet matte surface button at rest; transitions to semantic crimson/accent solid fill only during active listening, speaking, or voice discussion.

## Do's and Don'ts

- **Do** keep all CSS colors routed through `base.css` tokens so light/dark mode and user theme packs stay 100% reactive.
- **Do** use `font-mono tabular-nums` for dynamic counters (tokens, percentages, durations) to prevent horizontal jitter.
- **Don't** add zero-offset neon glow shadows (`shadow-glow`, `halo-pulse`), floating idle animations, or stacked card-on-card clutter in the sidebar.
- **Don't** hardcode hex colors inside `.tsx` components or add one-sided borders onto rounded cards.
