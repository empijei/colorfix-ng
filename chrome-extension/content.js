/**
 * colorfix-ng Chrome Extension content script.
 *
 * Injects the precompiled GPU-accelerated SVG <filter> at document_start and
 * applies it via a full-viewport backdrop-filter overlay (default) or root
 * <html> filter, with automatic fullscreen support, SPA DOM resilience, and
 * automatic pause on the colorfix-ng calibration app itself.
 */
(() => {
  if (window.__COLORFIX_NG_CONTENT_INITIALIZED__) return;
  window.__COLORFIX_NG_CONTENT_INITIALIZED__ = true;

  const STORAGE_KEY = "colorfix_ng_ext_v1";
  const FILTER_ID = "colorfix-ng-page-filter";
  const SVG_HOST_ID = "__colorfix_ng_svg_host__";
  const OVERLAY_ID = "__colorfix_ng_overlay__";
  const SVG_NS = "http://www.w3.org/2000/svg";

  let currentState = null;
  let lastAppliedMarkup = "";
  let lastAppliedMode = "";
  let isApplying = false;
  let fullscreenTarget = null;
  let fullscreenPrevFilter = "";
  let domObserver = null;

  function getHostname() {
    try {
      return window.location.hostname || window.location.protocol;
    } catch {
      return "";
    }
  }

  /**
   * Detects whether the current page is the colorfix-ng calibration app itself
   * so we don't double-filter Ishihara plates or the WebGL2 preview.
   */
  function detectColorfixCalibrationApp() {
    try {
      const hasRoot = Boolean(document.querySelector("app-root"));
      if (!hasRoot) return false;
      if (document.title && document.title.toLowerCase().includes("colorfix-ng")) {
        return true;
      }
      if (window.localStorage && window.localStorage.getItem("colorfix-ng:state:v1")) {
        return true;
      }
    } catch {
      // Ignore cross-origin / storage access errors
    }
    return false;
  }

  function isFilterActiveOnThisPage(state) {
    if (!state || !state.enabled || !state.svgFilterMarkup) return false;
    const host = getHostname();
    const disabledHosts = Array.isArray(state.disabledHosts)
      ? state.disabledHosts
      : [];
    if (host && disabledHosts.includes(host)) return false;

    const forceHosts = Array.isArray(state.forceEnabledHosts)
      ? state.forceEnabledHosts
      : [];
    if (
      state.autoPauseCalibrationApp !== false &&
      detectColorfixCalibrationApp() &&
      !(host && forceHosts.includes(host))
    ) {
      return false;
    }
    return true;
  }

  function ensureSvgFilter(filterMarkup) {
    const root = document.documentElement;
    if (!root) return false;

    let svg = document.getElementById(SVG_HOST_ID);
    if (!svg) {
      svg = document.createElementNS(SVG_NS, "svg");
      svg.id = SVG_HOST_ID;
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      svg.style.setProperty("position", "fixed", "important");
      svg.style.setProperty("width", "0", "important");
      svg.style.setProperty("height", "0", "important");
      svg.style.setProperty("top", "0", "important");
      svg.style.setProperty("left", "0", "important");
      svg.style.setProperty("overflow", "hidden", "important");
      svg.style.setProperty("pointer-events", "none", "important");
      svg.style.setProperty("margin", "0", "important");
      svg.style.setProperty("padding", "0", "important");
      svg.style.setProperty("border", "0", "important");
      root.appendChild(svg);
    }

    if (lastAppliedMarkup === filterMarkup && svg.querySelector(`#${FILTER_ID}`)) {
      return true;
    }

    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(
        `<svg xmlns="${SVG_NS}"><defs>${filterMarkup}</defs></svg>`,
        "image/svg+xml",
      );
      const defs = doc.querySelector("defs");
      if (!defs) return false;
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      svg.appendChild(document.importNode(defs, true));
      lastAppliedMarkup = filterMarkup;
      return true;
    } catch {
      return false;
    }
  }

  function ensureOverlay() {
    const root = document.documentElement;
    if (!root) return;

    let overlay = document.getElementById(OVERLAY_ID);
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = OVERLAY_ID;
      overlay.setAttribute("aria-hidden", "true");
      const s = overlay.style;
      s.setProperty("position", "fixed", "important");
      s.setProperty("inset", "0", "important");
      s.setProperty("width", "100vw", "important");
      s.setProperty("height", "100vh", "important");
      s.setProperty("pointer-events", "none", "important");
      s.setProperty("z-index", "2147483647", "important");
      s.setProperty("background", "transparent", "important");
      s.setProperty("margin", "0", "important");
      s.setProperty("padding", "0", "important");
      s.setProperty("border", "0", "important");
      s.setProperty("display", "block", "important");
      s.setProperty("visibility", "visible", "important");
      s.setProperty("opacity", "1", "important");
      root.appendChild(overlay);
    }
    overlay.style.setProperty(
      "backdrop-filter",
      `url(#${FILTER_ID})`,
      "important",
    );
    overlay.style.setProperty(
      "-webkit-backdrop-filter",
      `url(#${FILTER_ID})`,
      "important",
    );
  }

  function removeOverlay() {
    const overlay = document.getElementById(OVERLAY_ID);
    if (overlay && overlay.parentNode) {
      overlay.parentNode.removeChild(overlay);
    }
  }

  function clearRootFilter() {
    const root = document.documentElement;
    if (root && root.style.getPropertyValue("filter").includes(FILTER_ID)) {
      root.style.removeProperty("filter");
    }
  }

  function clearFullscreenFilter() {
    if (fullscreenTarget) {
      try {
        if (fullscreenPrevFilter) {
          fullscreenTarget.style.filter = fullscreenPrevFilter;
        } else {
          fullscreenTarget.style.removeProperty("filter");
        }
      } catch {
        // Element may have been detached
      }
      fullscreenTarget = null;
      fullscreenPrevFilter = "";
    }
  }

  function syncFullscreenFilter() {
    clearFullscreenFilter();
    if (!isFilterActiveOnThisPage(currentState)) return;
    if (currentState.applyMode === "root") return; // Already covers descendants
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && fsEl instanceof HTMLElement && fsEl !== document.documentElement) {
      fullscreenTarget = fsEl;
      fullscreenPrevFilter = fsEl.style.filter || "";
      fsEl.style.setProperty("filter", `url(#${FILTER_ID})`, "important");
    }
  }

  function teardown() {
    removeOverlay();
    clearRootFilter();
    clearFullscreenFilter();
    const svg = document.getElementById(SVG_HOST_ID);
    if (svg && svg.parentNode) svg.parentNode.removeChild(svg);
    lastAppliedMarkup = "";
    lastAppliedMode = "";
  }

  function applyState(state) {
    currentState = state;
    if (isApplying) return;
    isApplying = true;

    try {
      if (!isFilterActiveOnThisPage(state)) {
        teardown();
        return;
      }

      const ok = ensureSvgFilter(state.svgFilterMarkup);
      if (!ok) {
        teardown();
        return;
      }

      const mode = state.applyMode === "root" ? "root" : "overlay";
      if (mode === "root") {
        removeOverlay();
        clearFullscreenFilter();
        document.documentElement.style.setProperty(
          "filter",
          `url(#${FILTER_ID})`,
          "important",
        );
      } else {
        clearRootFilter();
        ensureOverlay();
        syncFullscreenFilter();
      }
      lastAppliedMode = mode;
    } finally {
      isApplying = false;
    }
  }

  function startObserver() {
    if (domObserver || !document.documentElement) return;
    domObserver = new MutationObserver(() => {
      if (isApplying || !currentState) return;
      const shouldBeActive = isFilterActiveOnThisPage(currentState);
      if (!shouldBeActive) {
        if (document.getElementById(SVG_HOST_ID) || document.getElementById(OVERLAY_ID)) {
          teardown();
        }
        return;
      }
      const hasSvg = Boolean(document.getElementById(SVG_HOST_ID));
      const mode = currentState.applyMode === "root" ? "root" : "overlay";
      const hasOverlay = mode === "overlay" ? Boolean(document.getElementById(OVERLAY_ID)) : true;
      if (!hasSvg || !hasOverlay || lastAppliedMode !== mode) {
        applyState(currentState);
      }
    });
    domObserver.observe(document.documentElement, { childList: true });
  }

  function loadAndApply() {
    try {
      chrome.storage.local.get(STORAGE_KEY, (res) => {
        if (chrome.runtime.lastError) return;
        applyState(res[STORAGE_KEY] || null);
      });
    } catch {
      // Extension context may be invalidated after reload
    }
  }

  // Listen for instant updates from popup or background shortcut
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[STORAGE_KEY]) return;
    applyState(changes[STORAGE_KEY].newValue || null);
  });

  // Respond to popup queries about this tab's status
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "COLORFIX_GET_PAGE_STATUS") {
      sendResponse({
        hostname: getHostname(),
        isColorfixApp: detectColorfixCalibrationApp(),
        active: isFilterActiveOnThisPage(currentState),
      });
      return true;
    }
    if (msg.type === "COLORFIX_READ_APP_STATE") {
      try {
        const raw = window.localStorage.getItem("colorfix-ng:state:v1");
        sendResponse({ ok: Boolean(raw), rawState: raw || null });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
      return true;
    }
  });

  document.addEventListener("fullscreenchange", syncFullscreenFilter);
  document.addEventListener("webkitfullscreenchange", syncFullscreenFilter);

  // Re-check colorfix-ng detection once DOM is ready (document_start runs before <title>/<app-root>)
  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        startObserver();
        if (currentState) applyState(currentState);
      },
      { once: true },
    );
  } else {
    startObserver();
  }

  loadAndApply();
})();
