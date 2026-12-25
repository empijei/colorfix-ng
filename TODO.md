# TODO — colorfix-ng Implementation Plan

Implementation roadmap based on [README.md](./README.md). Check off items as they are completed.

---

## Phase 0: Project Foundation
- [x] Initialize Lit + TypeScript + Rollup + `@web/dev-server` scaffold
- [x] Build initial circle-packed SVG `<ishihara-plate>` component (`src/components/ishihara-plate.ts`)
- [x] Document color science, algorithms, and module architecture in `README.md`
- [x] Establish clean, accessible base design tokens and layout styles in `styles.css` (neutral UI palette so chrome never interferes with color testing)
- [x] Remove placeholder `src/components/dummy-component.ts` once real views are wired up

---

## Phase 1: Color Science & Simulation Core
- [x] Create `src/lib/color-space.ts`
  - [x] Implement exact sRGB ↔ linear RGB transfer functions
  - [x] Implement linear RGB ↔ CIE XYZ (D65) ↔ LMS (Stockman–Sharpe / Hunt–Pointer–Estevez) matrices
  - [x] Implement linear RGB ↔ OKLab (`L, a, b`) conversions
  - [x] Implement gamut-checking and luminance-preserving soft gamut-compression helpers
- [x] Create `src/lib/machado.ts`
  - [x] Add Machado et al. (2009) 3×3 anomalous-trichromacy simulation matrices for Protan, Deutan, and Tritan (`severity = 0.0..1.0` in 0.1 steps with linear interpolation)
  - [x] Expose helpers to compute the blended simulation matrix for a 3-axis profile `(protan, deutan, tritan)`
  - [x] Expose helpers to compute cone-isolating / confusion vectors in linear RGB around a neutral D65 anchor
- [x] Create `src/lib/plate-colors.ts` (superseding HSL jitter in `src/lib/colors.ts`)
  - [x] Generate foreground/background dot color samplers strictly along a single cone axis (`protan`, `deutan`, `tritan`) or high-contrast `control` luminance mode
  - [x] Apply wide independent luminance jitter to both foreground and background dots while keeping chromaticity locked to the test vector (no off-axis hue jitter)
  - [x] Clamp/compress generated colors cleanly within sRGB gamut and track maximum achievable contrast per axis

---

## Phase 2: Ishihara Plate Upgrade & Adaptive Test Engine
- [x] Upgrade `src/components/ishihara-plate.ts`
  - [x] Support cone-isolating plate parameters (`axis`, `contrast`, `number`, `seed`) alongside custom colors
  - [x] Use the luminance-noise sampler from `src/lib/plate-colors.ts`
  - [x] Expose an offscreen canvas / image export helper so failed plates can be rendered inside the WebGL2 shader preview
- [x] Create `src/lib/test-engine.ts`
  - [x] Define core types: `ConeAxis`, `PlateSpec`, `PlateResult`, `AxisEstimate`, `VisionProfile`
  - [x] Implement control plate (plate 1, high luminance contrast)
  - [x] Implement early-exit screening across Protan (L), Deutan (M), and Tritan (S) axes
  - [x] Implement per-axis adaptive staircase (converging binary search / shrinking-step rule) to estimate JND contrast threshold in ~5–7 plates per affected axis
  - [x] Handle both numeric answers and `"cant-see"` responses cleanly, recording missed plates for later preview
  - [x] Normalize JND thresholds into a `VisionProfile` (`protan`, `deutan`, `tritan` severities in `[0, 1]`, primary classification, confidence/trial count)
  - [x] Support JSON serialization and validation for saving/loading profiles

---

## Phase 3: Hybrid GLSL Shader Generator & WebGL2 Preview Engine
- [x] Create `src/lib/shader-generator.ts`
  - [x] Define `ShaderParams` (`profile`, `strength`, `daltonizeMix`, `gamutSoftness`, `target`)
  - [x] Implement linear-light GLSL core `vec3 colorfix(vec3 srgb)`:
    - [x] sRGB ↔ linear conversion helpers
    - [x] **Stage A:** OKLab selective hue/chroma separation targeting low-to-mid-chroma confusion zones with neutral preservation (`chroma = 0 → shift = 0`) and soft saturation knee
    - [x] **Stage B:** Pre-baked Machado (2009) error computation `e = c - M_cvd * c` projected onto intact opponent/luminance channels, smoothly weighted by severity & `daltonizeMix`
    - [x] Smooth luminance-preserving gamut compression (no harsh channel clipping)
  - [x] Implement export target wrappers:
    - [x] Generic standalone GLSL (`vec3 colorfix(vec3 srgb)`)
    - [x] WebGL2 (`#version 300 es` fragment shader with live uniforms for in-app preview)
    - [x] Hyprland (`screen_shader`, GLSL ES 3.00)
    - [x] mpv (`//!HOOK MAIN` user shader)
    - [x] Picom (`#version 330`, `window-shader-fg`)
- [x] Create `src/lib/webgl-preview.ts`
  - [x] Build lightweight WebGL2 renderer compiling the generated WebGL2 shader directly (ensuring preview matches exported math)
  - [x] Support live uniform updates (strength, daltonize mix, severity) without shader recompilation
  - [x] Support split-screen Before/After comparison (`u_split` divider) and instant A/B toggle
  - [x] Support rendering canvas/SVG plates, generated confusion-swatch test charts, built-in sample scenes, and user-uploaded images

---

## Phase 4: Application UI & User Flow
- [x] Build `src/components/test-runner.ts`
  - [x] Display-check intro screen (brief instructions + start test + optional load saved profile JSON / quick demo preset)
  - [x] Plate view with numeric input, clickable keypad, keyboard shortcuts (`0–9`, `Backspace`, `Enter`, `Space`/`?` for *"Can't see a number"*), and progress indicator
- [x] Build `src/components/profile-summary.ts`
  - [x] Visualize measured Protan (L), Deutan (M), and Tritan (S) severity bars and JND thresholds
  - [x] Summarize primary CVD classification and trial history, with button to proceed to Live Preview or re-run test
- [x] Build `src/components/shader-preview.ts`
  - [x] Interactive WebGL2 viewport with draggable split-screen Before/After slider and hold-to-compare toggle
  - [x] Source selector: failed Ishihara plates from the user's test, muddy-color confusion swatches (red-brown vs. olive-green, UI badges, gradients), sample scenes, and drag-and-drop / file picker for user images
  - [x] Live tuning sliders: **Strength**, **Daltonization Mix**, and **Naturalness / Softness** (with reset to calibrated defaults)
- [x] Build `src/components/shader-export.ts`
  - [x] Target format switcher (Generic GLSL, WebGL2, Hyprland, mpv, Picom) with brief per-target usage hints
  - [x] Formatted code block with one-click Copy and `.glsl` Download
  - [x] Export / Import calibration profile JSON
- [x] Wire full multi-step flow in `src/app-root.ts`
  - [x] Step navigation bar (Welcome → Test → Profile → Preview & Tune → Export)
  - [x] Persist latest profile & tuning parameters in `localStorage` so refreshes don't lose results

---

## Phase 5: Verification & Polish
- [x] Verify color math invariants (neutral grays map strictly to themselves, smooth gradients have no discontinuities, cone-isolating vectors stay within gamut)
- [x] Verify all generated GLSL targets compile cleanly (at minimum live WebGL2 shader compilation with zero GLSL errors/warnings, and syntax checks for Hyprland/mpv/Picom templates)
- [x] Run `npm run typecheck` and `npm run build` cleanly with zero errors
- [x] End-to-end manual walkthrough in browser across normal vision, protanomaly, deuteranomaly, tritanomaly, and severe CVD paths
- [x] Check keyboard accessibility, responsive layout, and dark/light neutral background contrast
