/**
 * colorfix-ng Chrome Extension background service worker.
 *
 * Manages toolbar badge state, global toggle keyboard shortcut (Alt+Shift+C),
 * and automatic content-script injection into already-open tabs on install.
 */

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

async function getState() {
  const res = await chrome.storage.local.get(STORAGE_KEY);
  return { ...DEFAULT_STATE, ...(res[STORAGE_KEY] || {}) };
}

async function updateBadge(state) {
  const s = state || (await getState());
  if (!s.shader || !s.svgFilterMarkup) {
    await chrome.action.setBadgeText({ text: "" });
    return;
  }
  if (s.enabled) {
    await chrome.action.setBadgeText({ text: "ON" });
    await chrome.action.setBadgeBackgroundColor({ color: "#2b7a6b" });
    await chrome.action.setBadgeTextColor({ color: "#ffffff" });
  } else {
    await chrome.action.setBadgeText({ text: "OFF" });
    await chrome.action.setBadgeBackgroundColor({ color: "#525252" });
    await chrome.action.setBadgeTextColor({ color: "#e5e5e5" });
  }
}

async function injectIntoExistingTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    for (const tab of tabs) {
      if (typeof tab.id !== "number") continue;
      chrome.scripting
        .executeScript({
          target: { tabId: tab.id },
          files: ["content.js"],
        })
        .catch(() => {
          // Ignore restricted tabs (Chrome Web Store, PDF viewer, etc.)
        });
    }
  } catch {
    // Ignore query errors
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const state = await getState();
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
  await updateBadge(state);
  await injectIntoExistingTabs();
});

chrome.runtime.onStartup.addListener(async () => {
  await updateBadge();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STORAGE_KEY]) return;
  updateBadge(changes[STORAGE_KEY].newValue);
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-filter") return;
  const state = await getState();
  if (!state.shader) return;
  const next = { ...state, enabled: !state.enabled };
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  await updateBadge(next);
});
