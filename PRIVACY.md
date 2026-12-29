# Privacy Policy — colorfix-ng

**Last updated:** December 29, 2026

This Privacy Policy describes how the **colorfix-ng** web application and the **colorfix-ng — Page Shader Filter** browser extension handle user information.

## Summary

**colorfix-ng does not collect, store on external servers, transmit, sell, or share any personal data or browsing activity.** All calibration, shader generation, and page filtering run 100% locally in your browser.

## Local-Only Data Storage

To remember your calibration and filter preferences across sessions, data is stored exclusively on your device:

- **Web Application:** Stores your vision profile, shader tuning parameters, and selected export target in your browser's `localStorage` (`colorfix-ng:state:v1`).
- **Chrome Extension:** Stores your calibrated GLSL shader, compiled SVG filter markup, filter intensity/quality preferences, and per-site pause list in `chrome.storage.local` (`colorfix_ng_ext_v1`).

This data never leaves your browser unless you explicitly export a `.glsl` or `.json` file yourself.

## Network Activity & Analytics

- Neither the web application nor the Chrome extension makes external network requests.
- There is no analytics, telemetry, crash reporting, advertising, or third-party tracking code.

## Browser Extension Permissions

The Chrome extension requests the following permissions solely to perform its on-device color-correction function:

- **`storage`**: Persists your calibrated shader, filter preferences, and paused-site list locally.
- **`activeTab`**: Reads the hostname of the currently active tab when you open the popup so you can pause or resume filtering on that site.
- **`scripting` and `<all_urls>`**: Applies the local SVG color-correction overlay to web pages (including tabs already open when you install the extension) and reads your active calibration from an open `colorfix-ng` tab when you click **Sync from colorfix-ng Tab**. No page contents or URLs are logged or sent anywhere.

## Deleting Your Data

You can clear all stored data at any time by clearing site data for `colorfix-ng` or removing/uninstalling the Chrome extension.

## Contact

If you have questions about this privacy policy, please open an issue at:
https://github.com/empijei/colorfix-ng/issues
