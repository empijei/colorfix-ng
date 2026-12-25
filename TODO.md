# TODO — colorfix-ng Implementation Plan

Implementation roadmap based on [README.md](./README.md). Check off items as they are completed.

---

## Phase 0: Project Foundation
- [x] Initialize Lit + TypeScript + Rollup + `@web/dev-server` scaffold
- [x] Build initial circle-packed SVG `<ishihara-plate>` component (`src/components/ishihara-plate.ts`)
- [x] Document color science, algorithms, and module architecture in `README.md`
- [ ] Establish clean, accessible base design tokens and layout styles in `styles.css` (neutral UI palette so chrome never interferes with color testing)
- [ ] Remove placeholder `src/components/dummy-component.ts` once real views are wired up

---

## Phase 1: Color Science & Simulation Core
- [ ] Create `src/lib/color-space.ts`
  - [ ] Implement exact sRGB ↔ linear RGB transfer functions
  - [ ] Implement linear RGB ↔ CIE XYZ (D65) ↔ LMS (Stockman–Sharpe / Hunt–Pointer–Estevez) matrices
  - [ ] Implement linear RGB ↔ OKLab (`L, a, b`) conversions
  - [ ] Implement gamut-checking and luminance-preserving soft gamut-compression helpers
- [ ] Create `src/lib/machado.ts`
  - [ ] Add Machado et al. (2009) 3×3 anomalous-trichromacy simulation matrices for Protan, Deutan, and Tritan (`severity = 0.0..1.0` in 0.1 steps with linear interpolation)
  - [ ] Expose helpers to compute the blended simulation matrix for a 3-axis profile `(protan, deutan, tritan)`
  - [ ] Expose helpers to compute cone-isolating / confusion vectors in linear RGB around a neutral D65 anchor
- [ ] Create `src/lib/plate-colors.ts` (superseding HSL jitter in `src/lib/colors.ts`)
  - [ ] Generate foreground/background dot color samplers strictly along a single cone axis (`protan`, `deutan`, `tritan`) or high-contrast `control` luminance mode
  - [ ] Apply wide independent luminance jitter to both foreground and background dots while keeping chromaticity locked to the test vector (no off-axis hue jitter)
  - [ ] Clamp/compress generated colors cleanly within sRGB gamut and track maximum achievable contrast per axis

---

## Phase 2: Ishihara Plate Upgrade & Adaptive Test Engine
- [ ] Upgrade `src/components/ishihara-plate.ts`
  - [ ] Support cone-isolating plate parameters (`axis`, `contrast`, `number`, `seed`) alongside custom colors
  - [ ] Use the luminance-noise sampler from `src/lib/plate-colors.ts`
  - [ ] Expose an offscreen canvas / image export helper so failed plates can be rendered inside the WebGL2 shader preview
- [ ] Create `src/lib/test-engine.ts`
  - [ ] Define core types: `ConeAxis`, `PlateSpec`, `PlateResult`, `AxisEstimate`, `VisionProfile`
  - [ ] Implement control plate (plate 1, high luminance contrast)
  - [ ] Implement early-exit screening across Protan (L), Deutan (M), and Tritan (S) axes
  - [ ] Implement per-axis adaptive staircase (converging binary search / shrinking-step rule) to estimate JND contrast threshold in ~5–7 plates per affected axis
  - [ ] Handle both numeric answers and `"cant-see"` responses cleanly, recording missed plates for later preview
  - [ ] Normalize JND thresholds into a `VisionProfile` (`protan`, `deutan`, `tritan` severities in `[0, 1]`, primary classification, confidence/trial count)
  - [ ] Support JSON serialization and validation for saving/loading profiles

---

## Phase 3: Hybrid GLSL Shader Generator & WebGL2 Preview Engine
- [ ] Create `src/lib/shader-generator.ts`
  - [ ] Define `ShaderParams` (`profile`, `strength`, `daltonizeMix`, `gamutSoftness`, `target`)
  - [ ] Implement linear-light GLSL core `vec3 colorfix(vec3 srgb)`:
    - [ ] sRGB ↔ linear conversion helpers
    - [ ] **Stage A:** OKLab selective hue/chroma separation targeting low-to-mid-chroma confusion zones with neutral preservation (`chroma = 0 → shift = 0`) and soft saturation knee
    - [ ] **Stage B:** Pre-baked Machado (2009) error computation `e = c - M_cvd * c` projected onto intact opponent/luminance channels, smoothly weighted by severity & `daltonizeMix`
    - [ ] Smooth luminance-preserving gamut compression (no harsh channel clipping)
  - [ ] Implement export target wrappers:
    - [ ] Generic standalone GLSL (`vec3 colorfix(vec3 srgb)`)
    - [ ] WebGL2 (`#version 300 es` fragment shader with live uniforms for in-app preview)
    - [ ] Hyprland (`screen_shader`, GLSL ES 3.00)
    - [ ] mpv (`//!HOOK MAIN` user shader)
    - [ ] Picom (`#version 330`, `window-shader-fg`)
- [ ] Create `src/lib/webgl-preview.ts`
  - [ ] Build lightweight WebGL2 renderer compiling the generated WebGL2 shader directly (ensuring preview matches exported math)
  - [ ] Support live uniform updates (strength, daltonize mix, severity) without shader recompilation
  - [ ] Support split-screen Before/After comparison (`u_split` divider) and instant A/B toggle
  - [ ] Support rendering canvas/SVG plates, generated confusion-swatch test charts, built-in sample scenes, and user-uploaded images

---

## Phase 4: Application UI & User Flow
- [ ] Build `src/components/test-runner.ts`
  - [ ] Display-check intro screen (brief instructions + start test + optional load saved profile JSON / quick demo preset)
  - [ ] Plate view with numeric input, clickable keypad, keyboard shortcuts (`0–9`, `Backspace`, `Enter`, `Space`/`?` for *"Can't see a number"*), and progress indicator
- [ ] Build `src/components/profile-summary.ts`
  - [ ] Visualize measured Protan (L), Deutan (M), and Tritan (S) severity bars and JND thresholds
  - [ ] Summarize primary CVD classification and trial history, with button to proceed to Live Preview or re-run test
- [ ] Build `src/components/shader-preview.ts`
  - [ ] Interactive WebGL2 viewport with draggable split-screen Before/After slider and hold-to-compare toggle
  - [ ] Source selector: failed Ishihara plates from the user's test, muddy-color confusion swatches (red-brown vs. olive-green, UI badges, gradients), sample scenes, and drag-and-drop / file picker for user images
  - [ ] Live tuning sliders: **Strength**, **Daltonization Mix**, and **Naturalness / Softness** (with reset to calibrated defaults)
- [ ] Build `src/components/shader-export.ts`
  - [ ] Target format switcher (Generic GLSL, WebGL2, Hyprland, mpv, Picom) with brief per-target usage hints
  - [ ] Formatted code block with one-click Copy and `.glsl` Download
  - [ ] Export / Import calibration profile JSON
- [ ] Wire full multi-step flow in `src/app-root.ts`
  - [ ] Step navigation bar (Welcome → Test → Profile → Preview & Tune → Export)
  - [ ] Persist latest profile & tuning parameters in `localStorage` so refreshes don't lose results

---

## Phase 5: Verification & Polish
- [ ] Verify color math invariants (neutral grays map strictly to themselves, smooth gradients have no discontinuities, cone-isolating vectors stay within gamut)
- [ ] Verify all generated GLSL targets compile cleanly (at minimum live WebGL2 shader compilation with zero GLSL errors/warnings, and syntax checks for Hyprland/mpv/Picom templates)
- [ ] Run `npm run typecheck` and `npm run build` cleanly with zero errors
- [ ] End-to-end manual walkthrough in browser across normal vision, protanomaly, deuteranomaly, tritanomaly, and severe CVD paths
- [ ] Check keyboard accessibility, responsive layout, and dark/light neutral background contrast
