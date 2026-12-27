/**
 * colorfix-ng Chrome Extension popup controller.
 *
 * Compiles & validates GLSL shaders via WebGL2, renders a live split-screen
 * preview, builds the precompiled GPU SVG <filter>, and syncs settings to all
 * open Chrome tabs via chrome.storage.local.
 */

import { parseShaderOrProfileInput } from "./lib/shader-parser.js";
import {
  buildCustomGlslSvgFilter,
  buildExactColorfixSvgFilter,
  buildLinearMatrixSvgFilter,
} from "./lib/svg-filter-builder.js";
import {
  PopupGlPreview,
  fitCustomGlslSvgModel,
  fitLinearRgbMatrix,
  sampleGlslColorCube,
} from "./lib/webgl-compiler.js";

const STORAGE_KEY = "colorfix_ng_ext_v1";

const DEFAULT_STATE = {
  enabled: true,
  intensity: 1.0,
  qualityMode: "exact",
  applyMode: "overlay",
  autoPauseCalibrationApp: true,
  disabledHosts: [],
  forceEnabledHosts: [],
  shader: null,
  svgFilterMarkup: "",
};

const els = {
  masterToggle: document.getElementById("master-toggle"),
  statusDot: document.getElementById("status-dot"),
  siteStatusText: document.getElementById("site-status-text"),
  siteToggleBtn: document.getElementById("site-toggle-btn"),
  previewSection: document.getElementById("preview-section"),
  profileBadge: document.getElementById("profile-badge"),
  axesMeta: document.getElementById("axes-meta"),
  previewWrap: document.getElementById("preview-wrap"),
  previewCanvas: document.getElementById("preview-canvas"),
  intensitySlider: document.getElementById("intensity-slider"),
  intensityValue: document.getElementById("intensity-value"),
  toggleEditorBtn: document.getElementById("toggle-editor-btn"),
  shaderEditorBody: document.getElementById("shader-editor-body"),
  syncTabBtn: document.getElementById("sync-tab-btn"),
  fileInput: document.getElementById("file-input"),
  glslInput: document.getElementById("glsl-input"),
  applyBtn: document.getElementById("apply-btn"),
  clearBtn: document.getElementById("clear-btn"),
  statusMsg: document.getElementById("status-msg"),
  qualitySelect: document.getElementById("quality-select"),
  applyModeSelect: document.getElementById("apply-mode-select"),
  autoPauseCheckbox: document.getElementById("auto-pause-checkbox"),
};

let state = { ...DEFAULT_STATE };
let pageInfo = { hostname: "", isColorfixApp: false, active: false, restricted: false };
let glPreview = null;
let splitPos = 0.5;
let editorExpanded = true;

function showMessage(text, kind = "info") {
  if (!text) {
    els.statusMsg.hidden = true;
    els.statusMsg.textContent = "";
    els.statusMsg.className = "message";
    return;
  }
  els.statusMsg.hidden = false;
  els.statusMsg.textContent = text;
  els.statusMsg.className = `message ${kind}`;
}

function buildFilterMarkupForState(st) {
  if (!st.shader) return "";
  const { shader, intensity, qualityMode } = st;

  if (qualityMode === "fast" && Array.isArray(shader.fastMatrix3x3)) {
    return buildLinearMatrixSvgFilter(shader.fastMatrix3x3, intensity);
  }
  if (shader.kind === "exact-colorfix" && shader.severities && shader.tuning && shader.cvdMat) {
    return buildExactColorfixSvgFilter({
      severities: shader.severities,
      tuning: shader.tuning,
      cvdMat: shader.cvdMat,
      intensityScale: intensity,
    });
  }
  if (shader.customModel) {
    return buildCustomGlslSvgFilter(shader.customModel, intensity);
  }
  if (Array.isArray(shader.fastMatrix3x3)) {
    return buildLinearMatrixSvgFilter(shader.fastMatrix3x3, intensity);
  }
  return "";
}

async function saveState(nextState) {
  nextState.svgFilterMarkup = buildFilterMarkupForState(nextState);
  state = nextState;
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
  renderUi();
}

async function queryActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url) {
      pageInfo = { hostname: "", isColorfixApp: false, active: false, restricted: true };
      return;
    }
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      pageInfo = {
        hostname: url.protocol.replace(":", ""),
        isColorfixApp: false,
        active: false,
        restricted: true,
      };
      return;
    }
    const hostname = url.hostname;
    try {
      const resp = await chrome.tabs.sendMessage(tab.id, {
        type: "COLORFIX_GET_PAGE_STATUS",
      });
      pageInfo = {
        tabId: tab.id,
        hostname: resp?.hostname || hostname,
        isColorfixApp: Boolean(resp?.isColorfixApp),
        active: Boolean(resp?.active),
        restricted: false,
      };
    } catch {
      // Content script not injected yet (e.g. tab open before extension install)
      pageInfo = {
        tabId: tab.id,
        hostname,
        isColorfixApp: (tab.title || "").toLowerCase().includes("colorfix-ng"),
        active: false,
        restricted: false,
      };
    }
  } catch {
    pageInfo = { hostname: "", isColorfixApp: false, active: false, restricted: true };
  }
}

function renderSiteBar() {
  const host = pageInfo.hostname;
  const disabledHosts = state.disabledHosts || [];
  const forceHosts = state.forceEnabledHosts || [];
  const isSiteDisabled = Boolean(host && disabledHosts.includes(host));
  const isAutoPaused =
    pageInfo.isColorfixApp &&
    state.autoPauseCalibrationApp !== false &&
    !(host && forceHosts.includes(host));

  els.statusDot.className = "dot";

  if (!state.shader) {
    els.siteStatusText.textContent = "No shader loaded yet";
    els.siteToggleBtn.hidden = true;
    return;
  }

  if (pageInfo.restricted) {
    els.siteStatusText.textContent = `Chrome internal page (${host || "restricted"})`;
    els.siteToggleBtn.hidden = true;
    return;
  }

  if (!state.enabled) {
    els.siteStatusText.textContent = "Filter disabled globally";
    els.siteToggleBtn.hidden = true;
    return;
  }

  els.siteToggleBtn.hidden = !host;

  if (isSiteDisabled) {
    els.statusDot.classList.add("paused");
    els.siteStatusText.textContent = `Paused on ${host}`;
    els.siteToggleBtn.textContent = "Resume Site";
  } else if (isAutoPaused) {
    els.statusDot.classList.add("paused");
    els.siteStatusText.textContent = `Auto-paused on colorfix-ng`;
    els.siteToggleBtn.textContent = "Force Enable";
  } else {
    els.statusDot.classList.add("active");
    els.siteStatusText.textContent = `Active on ${host || "this page"}`;
    els.siteToggleBtn.textContent = "Pause Site";
  }
}

function renderPreview() {
  if (!state.shader) {
    els.previewSection.hidden = true;
    return;
  }
  els.previewSection.hidden = false;

  const sh = state.shader;
  els.profileBadge.textContent = `${sh.classification} · ${sh.sourceFormat}`;
  if (sh.severities) {
    const p = Math.round(sh.severities.protan * 100);
    const d = Math.round(sh.severities.deutan * 100);
    const t = Math.round(sh.severities.tritan * 100);
    els.axesMeta.textContent = `L ${p}% · M ${d}% · S ${t}%`;
  } else {
    els.axesMeta.textContent = "Custom GLSL";
  }

  if (!glPreview) {
    try {
      glPreview = new PopupGlPreview(els.previewCanvas);
    } catch {
      return;
    }
  }
  try {
    glPreview.setShader(sh.coreGlsl);
    glPreview.render(splitPos, state.intensity);
  } catch {
    // Ignore preview render failure
  }
}

function renderUi() {
  const hasShader = Boolean(state.shader);
  els.masterToggle.disabled = !hasShader;
  els.masterToggle.checked = hasShader && Boolean(state.enabled);

  els.intensitySlider.value = String(state.intensity);
  els.intensityValue.textContent = `${Math.round(state.intensity * 100)}%`;

  els.qualitySelect.value = state.qualityMode || "exact";
  els.applyModeSelect.value = state.applyMode || "overlay";
  els.autoPauseCheckbox.checked = state.autoPauseCalibrationApp !== false;

  els.clearBtn.hidden = !hasShader;
  els.toggleEditorBtn.hidden = !hasShader;
  els.shaderEditorBody.hidden = hasShader && !editorExpanded;
  els.toggleEditorBtn.textContent = editorExpanded ? "Hide Editor" : "Edit GLSL";

  renderSiteBar();
  renderPreview();
}

/**
 * Parses, validates via WebGL2 GPU compilation, fits fallback matrices/curves,
 * and saves the compiled shader to chrome.storage.local.
 */
async function compileAndApplyRawInput(rawText, sourceHint = "") {
  showMessage("Compiling GLSL shader on GPU...", "info");
  try {
    const parsed = parseShaderOrProfileInput(rawText);

    // Compile and sample on WebGL2 GPU — verifies syntax & fits Fast Matrix + custom curves
    const { inputsSrgb, outputsSrgb } = sampleGlslColorCube(parsed.coreGlsl, 11);
    const fastMatrix3x3 = fitLinearRgbMatrix(inputsSrgb, outputsSrgb);
    const customModel =
      parsed.kind === "custom-glsl"
        ? fitCustomGlslSvgModel(inputsSrgb, outputsSrgb)
        : null;

    const shaderRecord = {
      kind: parsed.kind,
      sourceFormat: sourceHint || parsed.sourceFormat,
      classification: parsed.classification,
      severities: parsed.severities || null,
      tuning: parsed.tuning || null,
      cvdMat: parsed.cvdMat || null,
      fastMatrix3x3,
      customModel,
      coreGlsl: parsed.coreGlsl,
      rawGlsl: parsed.rawGlsl,
      updatedAt: Date.now(),
    };

    editorExpanded = false;
    await saveState({
      ...state,
      enabled: true,
      shader: shaderRecord,
    });

    const modeDesc =
      parsed.kind === "exact-colorfix"
        ? "Exact OKLab + Machado GPU filter"
        : "Custom GLSL nonlinear GPU filter";
    showMessage(
      `Compiled & applied (${parsed.classification} · ${modeDesc}).`,
      "ok",
    );
  } catch (err) {
    showMessage(
      err instanceof Error ? err.message : "Failed to compile GLSL shader.",
      "error",
    );
  }
}

/**
 * Looks for an open colorfix-ng tab (preferring the active tab) and imports
 * its saved calibration state directly from localStorage.
 */
async function syncFromColorfixTab() {
  showMessage("Looking for colorfix-ng calibration state...", "info");
  try {
    const allTabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    // Put active tab first, then tabs whose title/URL mentions colorfix
    const sorted = [...allTabs].sort((a, b) => {
      if (a.active && !b.active) return -1;
      if (!a.active && b.active) return 1;
      const aMatch = (a.title || "").toLowerCase().includes("colorfix") ? 1 : 0;
      const bMatch = (b.title || "").toLowerCase().includes("colorfix") ? 1 : 0;
      return bMatch - aMatch;
    });

    for (const tab of sorted) {
      if (typeof tab.id !== "number") continue;
      try {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => window.localStorage.getItem("colorfix-ng:state:v1"),
        });
        if (result) {
          els.glslInput.value = result;
          await compileAndApplyRawInput(result, "colorfix-ng Tab");
          return;
        }
      } catch {
        // Ignore tabs we cannot inspect
      }
    }

    showMessage(
      "No calibrated colorfix-ng profile found in open tabs. Complete calibration in colorfix-ng first, or paste your exported .glsl shader below.",
      "error",
    );
  } catch (err) {
    showMessage(
      err instanceof Error ? err.message : "Could not read colorfix-ng tab.",
      "error",
    );
  }
}

// Event Listeners
els.masterToggle.addEventListener("change", async () => {
  await saveState({ ...state, enabled: els.masterToggle.checked });
});

els.siteToggleBtn.addEventListener("click", async () => {
  const host = pageInfo.hostname;
  if (!host) return;
  const disabled = new Set(state.disabledHosts || []);
  const forced = new Set(state.forceEnabledHosts || []);

  if (disabled.has(host)) {
    disabled.delete(host);
  } else if (
    pageInfo.isColorfixApp &&
    state.autoPauseCalibrationApp !== false &&
    !forced.has(host)
  ) {
    forced.add(host);
  } else {
    disabled.add(host);
    forced.delete(host);
  }

  await saveState({
    ...state,
    disabledHosts: [...disabled],
    forceEnabledHosts: [...forced],
  });
});

let intensityTimer = null;
els.intensitySlider.addEventListener("input", () => {
  const val = parseFloat(els.intensitySlider.value);
  state.intensity = val;
  els.intensityValue.textContent = `${Math.round(val * 100)}%`;
  if (glPreview && state.shader) {
    glPreview.render(splitPos, val);
  }
  clearTimeout(intensityTimer);
  intensityTimer = setTimeout(() => {
    saveState({ ...state, intensity: val });
  }, 60);
});

els.toggleEditorBtn.addEventListener("click", () => {
  editorExpanded = !editorExpanded;
  if (editorExpanded && state.shader && !els.glslInput.value.trim()) {
    els.glslInput.value = state.shader.rawGlsl || state.shader.coreGlsl || "";
  }
  renderUi();
});

els.applyBtn.addEventListener("click", () => {
  compileAndApplyRawInput(els.glslInput.value);
});

els.syncTabBtn.addEventListener("click", () => {
  syncFromColorfixTab();
});

els.fileInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    const text = await file.text();
    els.glslInput.value = text;
    await compileAndApplyRawInput(text);
  } catch (err) {
    showMessage(err instanceof Error ? err.message : "Failed to read file.", "error");
  }
});

els.clearBtn.addEventListener("click", async () => {
  els.glslInput.value = "";
  editorExpanded = true;
  await saveState({
    ...state,
    shader: null,
    svgFilterMarkup: "",
  });
  showMessage("Shader cleared.", "info");
});

els.qualitySelect.addEventListener("change", async () => {
  await saveState({ ...state, qualityMode: els.qualitySelect.value });
});

els.applyModeSelect.addEventListener("change", async () => {
  await saveState({ ...state, applyMode: els.applyModeSelect.value });
});

els.autoPauseCheckbox.addEventListener("change", async () => {
  await saveState({
    ...state,
    autoPauseCalibrationApp: els.autoPauseCheckbox.checked,
  });
});

// Interactive split-screen drag on preview canvas
let draggingSplit = false;
function updateSplitFromPointer(ev) {
  const rect = els.previewWrap.getBoundingClientRect();
  splitPos = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  if (glPreview && state.shader) {
    glPreview.render(splitPos, state.intensity);
  }
}
els.previewWrap.addEventListener("pointerdown", (ev) => {
  draggingSplit = true;
  els.previewWrap.setPointerCapture(ev.pointerId);
  updateSplitFromPointer(ev);
});
els.previewWrap.addEventListener("pointermove", (ev) => {
  if (!draggingSplit) return;
  updateSplitFromPointer(ev);
});
els.previewWrap.addEventListener("pointerup", () => {
  draggingSplit = false;
});

// Initialize popup
async function init() {
  const res = await chrome.storage.local.get(STORAGE_KEY);
  state = { ...DEFAULT_STATE, ...(res[STORAGE_KEY] || {}) };
  editorExpanded = !state.shader;
  if (state.shader && state.shader.rawGlsl) {
    els.glslInput.value = state.shader.rawGlsl;
  }
  await queryActiveTab();
  renderUi();
}

init();
