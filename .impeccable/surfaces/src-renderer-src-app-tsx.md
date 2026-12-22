---
version: 1
slug: "src-renderer-src-app-tsx"
primary_target: "src/renderer/src/App.tsx"
related_targets: ["src/renderer/src/styles/base.css","src/renderer/src/components/TitleBar.tsx","src/renderer/src/components/Sidebar.tsx","src/renderer/src/components/GlobalChatInput.tsx"]
---

# Surface Brief — Ximo-Agent Desktop Workbench

- **Scope:** Full desktop application shell and core working surfaces (`src/renderer/src/App.tsx`, `TitleBar.tsx`, `Sidebar.tsx`, `GlobalChatInput.tsx`, `ModeWelcome.tsx`, `OfficeLayout.tsx`, `CodingLayout.tsx`, `DesignLayout.tsx`, `Transcript` & `VoiceOrb`, plus `styles/base.css`, `glass.css`, `buttons.css`, `effects.css`, `transcript/*.css`)
- **Mode:** Operate
- **Audience & Job:** Developer-first desktop productivity users running long coding, debugging, parallel DeepSeek-V4.1-Flash-1214 tool execution, and ximo-OS isolated desktop workflows across Work / +Code / Design modes.
- **Constraints:** Preserve frameless rounded window, light/dark dual themes, user-customizable `--theme-color` & static/video wallpapers, right-panel Agent Desktop / embedded browser linkage, VoiceOrb entry, and all real Zustand store bindings. Zero mock data; `.tsx` ≤ 400 lines; CSS tokens only.

## Direction contract

- **THESIS:** Replace the generic neon-purple AI chat template (glowing purple square hero, screaming purple CTA/orb, noisy floating pills, muddy wallpaper legibility) with an **Operational Line Workbench** — a calm mineral-slate rail and hairline-aligned operational canvas where a single crisp route line tracks active mode, active session, and parallel tool execution.
- **OWN-WORLD:** Mineral-white canvas (`#F7F8FA`) + steel-slate navigation rail (`#ECEFF4`) + deep graphite ink (`#11161F`) in light mode; deep obsidian canvas (`#0E1116`) + darker rail (`#090C10`) + crisp silver ink (`#F1F5F9`) in dark mode; calibrated wallpaper scrim when custom backgrounds are active; 1px structural hairlines instead of blurred glow halos; strict `tabular-nums` monospace telemetry; user `--theme-color` reserved strictly for active operational track, current selection, and primary execute action.
- **STORY:** Developers open Ximo-Agent and immediately trust it as a native precision instrument: switch modes in a compact 44px top bar, navigate context/capabilities/tasks along a quiet steel-slate rail without giant bottom card clutter, dispatch parallel commands from a clean hairline composer dock, and watch parallel tool lanes unfold along a crisp vertical operational track.
- **FIRST VIEWPORT:** 44px single-row frameless TitleBar (left segmented Work/+Code/Design switch with crisp solid active thumb, center live task status + subtle running dot, right panel toggle & native window controls); 236px mineral-slate Sidebar (compact high-contrast dark/ink New Task button with `Ctrl+N`, quiet uppercase section headers, single-line nav items with clean tabular badges, hairline-bordered active task row with left operational track indicator and compact percentage instead of grey bars, quiet inline footer for Token Stats & Settings); centered workstage (calm operational ModeWelcome with model/capability status strip and zero giant bouncing purple box, plus a single crisp 12px-radius composer dock with restrained hairline chips and clean square-rounded send button); understated quiet VoiceOrb docked unobtrusively at bottom-right.
- **FORM:** Operational Line Workbench (Japanese railway operational diagram discipline translated to Operate-mode palette, type, density, and vertical operational track signature move), candidate 5 on the grounded list, `seed:da9ee4dbb1f62f1a`. Raised by `ikeda-datamatics` (zero-ornament tabular precision), `crouwel-grid-specimen` (strict 4px/8px structural alignment), `editorial-sequence-montage-botanical-folio-season` (identical spatial scale across all 3 modes), and `pop-culture-shelf-vertical-video-feed-surface` (wallpaper-safe scrim legibility).
- **FINISH:** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
