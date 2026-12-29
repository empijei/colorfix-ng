# colorfix-ng

**Per-screen adaptive color-vision calibration and GLSL shader generator for people with color vision deficiency (CVD).**

`colorfix-ng` is a browser-based accessibility tool that measures how well you distinguish colors along each cone axis **on your current display**, then generates a lightweight, personalized GLSL fragment shader that subtly shifts ambiguous colors into ranges you can tell apart more easily (for example, separating muddy reddish-brown from olive-green without tinting grays or ruining natural contrast).

> **Note:** `colorfix-ng` is an accessibility calibration tool, not a clinical or medical diagnostic test.

---

## Why Calibrate on the Current Screen?

Standard printed tests assume calibrated inks under standardized lighting. On a computer monitor, what reaches your eyes is the combined output of:

1. Your cone photoreceptors (**L** / protan, **M** / deutan, **S** / tritan), and
2. Your display's actual primaries, gamma/transfer curve, brightness, OS color profile (e.g., Night Shift / f.lux), and ambient lighting.

By running an adaptive test directly on the target screen, `colorfix-ng` calibrates the **joint eye + display system** and bakes the resulting parameters straight into a GLSL shader tuned for that setup.

---

## Application Flow

1. **Display Check** — Brief guidance to keep your monitor at its normal brightness and color settings.
2. **Adaptive Ishihara-Style Test (~15–20 plates)** — Number-plate recognition with keyboard/keypad entry and a *"Can't see a number"* option to prevent forced guessing.
3. **Vision Profile Summary** — Displays estimated thresholds and severity (`0–100%`) across the Protan (L), Deutan (M), and Tritan (S) axes, plus the primary classification.
4. **Live WebGL2 Preview & Fine-Tuning** — Runs the generated GLSL shader in real time with a split-screen Before/After comparison on:
   - The exact Ishihara plates you missed during the test (instant verification),
   - Curated confusion swatches (e.g., muddy red-brown vs. olive-green, UI status indicators, gradients),
   - Built-in sample scenes and user-uploaded images,
   - Real-time sliders for **Strength**, **Daltonization Mix**, and **Naturalness / Gamut Roll-off**.
5. **GLSL Shader & Profile Export** — Copy or download a self-contained `.glsl` shader with your calibrated constants baked in, formatted for your target runtime, plus JSON export/import of your calibration profile.

---

## Algorithms & Color Science

### 1. Cone-Isolating Ishihara Plate Generation

Naive HSL-based plates leak luminance cues because equal HSL lightness does not equal perceived luminance (especially for protan viewers, for whom reds appear markedly darker than greens). To ensure plates test **chromatic** discrimination only:

- **Linear-Light Color Space:** Plate colors are computed in linear sRGB ↔ LMS cone space (using Stockman–Sharpe / Machado et al. 2009 fundamentals) and encoded back to sRGB only at render time.
- **Confusion-Axis Stimuli:** Starting from a neutral D65 mid-luminance anchor, foreground dot chromaticity is shifted strictly along a single cone-isolating / confusion vector:
  - **Protan (L-cone axis):** varies L while holding M and S constant.
  - **Deutan (M-cone axis):** varies M while holding L and S constant.
  - **Tritan (S-cone axis):** varies S while holding L and M constant.
- **Luminance Camouflage (No Hue Jitter):** Rather than jittering hue (which can push dots off the confusion line and reveal the digit), each foreground and background dot receives independent, wide random **luminance jitter**. This masks any residual display luminance error as well as the protan luminosity shift.
- **Spatial Packing:** Multi-pass circle packing with boundary-straddle rejection preserves crisp glyph silhouettes without density cues.

### 2. Adaptive Threshold Estimation

Inspired by digital psychophysical tests (Cambridge Colour Test / Rabin Cone Contrast Test):

1. **Control Plate (1 plate):** High luminance-contrast plate confirming input responsiveness and UI familiarity.
2. **Early-Exit Screening:** Probes each of the three axes (L, M, S) at a low-to-moderate chromatic contrast. Axes that pass clearly terminate early so users with single-axis or mild deficiencies finish quickly.
3. **Per-Axis Adaptive Staircase:** For any missed axis, a shrinking-step staircase (converging binary search / 1-up–2-down rule) narrows down the user's **Just Noticeable Difference (JND)** contrast threshold in ~5–7 steps per affected axis.
4. **Profile Mapping:** Measured thresholds are normalized to a continuous 3-axis severity vector `(protan, deutan, tritan) ∈ [0, 1]³` calibrated against the Machado et al. (2009) anomalous-trichromacy model.

### 3. Hybrid GLSL Color-Correction Shader

All shader math executes in **linear light** (`sRGB → linear → transform → sRGB`) and combines two complementary stages smoothly weighted by the user's measured severity:

#### Stage A — Selective Hue & Chroma Separation (Mild to Moderate Anomalous Trichromacy)
Partially colorblind viewers retain all three cone types, but their weakened opponent channel (`L − M` for protanomaly/deuteranomaly; `S − (L + M)` for tritanomaly) is compressed rather than absent.

- Transforms linear RGB to **OKLab** (perceptually uniform lightness `L` and opponent axes `a, b`).
- Computes a smooth proximity weight for colors lying near the user's confusion zone (e.g., low-to-mid chroma reddish-browns and olive-greens).
- Applies a gentle, continuous **opponent expansion and hue-repulsion shift** that pushes ambiguous hues apart toward clearer perceptual categories (e.g., muddy red-brown → clearer red; muddy olive → clearer green/teal).
- Uses a soft saturation knee / gamut-preserving chroma roll-off so already-vivid primaries do not harshly clip.

#### Stage B — Machado-Based Cross-Axis Daltonization (Moderate to Severe CVD)
As deficiency severity approaches full dichromacy (`severity → 1.0`), amplifying the weakened opponent axis alone yields diminishing returns. Stage B smoothly blends in error redistribution:

- Evaluates the lost perceptual signal using the user's pre-baked **Machado et al. (2009)** simulation matrix $M_{\text{CVD}}(\text{type}, \text{severity})$:
  $$\mathbf{e} = \mathbf{c}_{\text{linear}} - M_{\text{CVD}} \cdot \mathbf{c}_{\text{linear}}$$
- Projects $\mathbf{e}$ into intact perceptual channels (blue/S-cone and subtle luminance separation for protan/deutan; red–green separation for tritan).
- Automatically blends Stage A and Stage B based on severity (with manual override in the Live Preview).

#### Visual Invariants
- **Neutral Preservation:** Black, white, and neutral grays map to themselves (`shift = 0` when `chroma = 0`), avoiding tinted UI chrome or unreadable text.
- **Smoothness ($C^1$):** No hard thresholds or piecewise jumps, preventing banding or posterization in gradients and photos.
- **Gamut Safety:** Out-of-gamut linear RGB results are smoothly compressed back toward the pixel's original luminance rather than hard-clamped per channel.

---

## Supported GLSL Export Targets

The shader generator outputs the same calibrated `vec3 colorfix(vec3 srgb)` core wrapped for the target of your choice:

| Target | Format / Conventions | Typical Use |
| --- | --- | --- |
| **Generic GLSL** | Standalone `vec3 colorfix(vec3 srgb)` helper | Embedding into custom shaders or engines |
| **WebGL2** | `#version 300 es` fragment shader (`u_texture`, `v_uv`) | Web apps, browser extensions, live preview |
| **Hyprland** | GLSL ES 3.00 `screen_shader` (`tex`, `v_texcoord`) | Wayland compositor full-screen filter |
| **mpv** | `//!HOOK MAIN` user shader (`HOOKED_tex`, `HOOKED_pos`) | Real-time video playback filter |
| **Picom** | OpenGL `#version 330` `window-shader-fg` (`tex`, `default_post_processing`) | X11 compositor window shader |

---

## Chrome Extension (Apply Shader to All Pages)

A self-contained Manifest V3 Chrome extension is included in [`chrome-extension/`](./chrome-extension/) that compiles your generated `colorfix-ng` shader and applies it across all web pages in real time.

### Install (Unpacked)

1. Download the pre-packaged extension archive directly from GitHub Pages ([`colorfix-ng-extension.zip`](https://empijei.github.io/colorfix-ng/colorfix-ng-extension.zip)) and unzip it — or clone this repo and use the `chrome-extension/` folder directly.
2. Open `chrome://extensions` in Chrome (or any Chromium-based browser).
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder (or `chrome-extension/`).

See [PRIVACY.md](./PRIVACY.md) for the extension's local-only privacy policy.

### Usage

- Click the **colorfix-ng** toolbar icon and either:
  - Click **Sync from colorfix-ng Tab** to grab your active calibration automatically,
  - Paste any exported `.glsl` shader (Generic, WebGL2, Hyprland, mpv, Picom, or custom `vec3 colorfix(vec3 srgb)`), or
  - Load a downloaded `.glsl` shader or `.json` profile file.
- The popup compiles and verifies the GLSL on the GPU via WebGL2 (with a draggable Before/After preview), translates it into a GPU-composited linear-light OKLab + Machado SVG filter applied via a full-viewport `backdrop-filter` overlay, and updates all open tabs immediately without reloading.
- Press `Alt+Shift+C` to toggle correction globally, pause individual sites from the popup, and keep calibration accurate with automatic pause on the `colorfix-ng` app itself.

---

## Architecture & Module Plan

Built as a lightweight, zero-framework-bloat SPA using **Lit**, **TypeScript**, **WebGL2**, and **Rollup**:

```text
src/
├── main.ts                       # App entrypoint
├── app-root.ts                   # Top-level view state & step orchestration
├── lib/
│   ├── color-space.ts            # sRGB <-> linear RGB <-> XYZ <-> LMS <-> OKLab
│   ├── machado.ts                # Machado (2009) CVD simulation matrices & severity interpolation
│   ├── plate-colors.ts           # Cone-isolating foreground/background & luminance-noise generator
│   ├── test-engine.ts            # Adaptive staircase state machine & profile scoring
│   ├── shader-generator.ts       # Parameterized GLSL core + WebGL2/Hyprland/mpv/Picom wrappers
│   └── webgl-preview.ts          # WebGL2 renderer for live shader preview & split-screen comparison
└── components/
    ├── ishihara-plate.ts         # Circle-packed SVG Ishihara plate component
    ├── test-runner.ts            # Interactive adaptive test UI (plate, keypad, keyboard shortcuts)
    ├── profile-summary.ts        # L/M/S severity breakdown & classification display
    ├── shader-preview.ts         # Live WebGL2 Before/After viewer + fine-tuning controls
    └── shader-export.ts          # Target selector, syntax-highlighted code view, copy/download
```

---

## Development

```bash
npm install
npm run dev
```

### Scripts

- `npm run dev` — Watch-compile TypeScript and start `@web/dev-server` for the SPA
- `npm run build` — Compile TypeScript, build the production bundle into `dist/`, and package `dist/colorfix-ng-extension.zip`
- `npm run package:extension` — Package `chrome-extension/` into `dist/colorfix-ng-extension.zip` (ready for unpacked install or Chrome Web Store upload)
- `npm run preview` — Serve the production bundle from `dist/`
- `npm run typecheck` — Type-check with `tsc --noEmit`

---

## References

- Machado, G. M., Oliveira, M. M., & Fernandes, L. A. F. (2009). *A Physiologically-based Model for Simulation of Color Vision Deficiency*. IEEE Transactions on Visualization and Computer Graphics, 15(6), 1291–1298.
- Mollon, J. D., & Regan, B. C. (2000). *Cambridge Colour Test Handbook*. Cambridge Research Systems.
- Rabin, J., Gooch, J., & Ivan, D. (2011). *Rapid Quantification of Color Vision: The Cone Contrast Test*. Investigative Ophthalmology & Visual Science, 52(2), 816–820.
- Ottosson, B. (2020). *A Perceptual Color Space for Image Processing (OKLab)*.
