/**
 * The version LangJack shows in the footer. Bump both numbers with the manifests and sw.js on a release:
 * APP_VERSION is the version in manifest.json / manifest.chrome.json / manifest.firefox.json, and sw.js names its cache
 * `langjack-pwa-v<APP_VERSION>-<APP_BUILD>`. test/test_footer.js fails when they disagree.
 */
export const APP_VERSION = '1.0.3';
export const APP_BUILD = 'r1';
