/**
 * Opening the workbench (index.html) from a web page: the floater's "open in workbench" button and the context menu item.
 *
 *  - the new tab opens right next to the page it came from (not at the far end of the tab strip);
 *  - at most `limit` workbench tabs are opened this way (1 to 3, the user's choice in the workbench Settings, 2 at first).
 *    When that many are open, the one opened longest ago is reused: it goes to the new text and is brought to the front.
 *    Reusing replaces what was in that tab, as opening the same text in a fresh workbench would show it.
 *
 * Pure logic over a small `api` ({ create, get, update, focusWindow }) and a `store` ({ get, set } of the tab ids), so it can be
 * tested without a browser. background.js supplies the real ones.
 */

export const DEFAULT_TAB_LIMIT = 2;
export const MIN_TAB_LIMIT = 1;
export const MAX_TAB_LIMIT = 3;

/** The tab limit from whatever was stored: a whole number from 1 to 3, else the default. */
export function clampTabLimit(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < MIN_TAB_LIMIT) return DEFAULT_TAB_LIMIT;
  return Math.min(n, MAX_TAB_LIMIT);
}

/**
 * The ids of the workbench tabs opened this way that are still open, oldest first. A tab that is gone, or that shows something
 * other than the workbench now (when the browser can tell), is forgotten.
 */
async function liveTabIds(ids, api, workbenchUrl) {
  const live = [];
  for (const id of ids) {
    let tab = null;
    try { tab = await api.get(id); } catch (_) { tab = null; }
    if (!tab) continue;
    if (tab.url && !tab.url.startsWith(workbenchUrl)) continue; // the tab went somewhere else: it is not ours any more
    live.push(id);
  }
  return live;
}

/**
 * Opens `url` (a workbench URL with its ?text=&lang=&tgt=) in a workbench tab.
 * @param {Object} o
 * @param {string} o.url  the workbench URL to show
 * @param {string} o.workbenchUrl  the URL of index.html without the query, to recognise workbench tabs
 * @param {{id:number, index:number, windowId?:number}|null} o.opener  the tab the request came from (the new tab opens next to it)
 * @param {number} o.limit  most workbench tabs to keep open this way
 * @param {{create:Function, get:Function, update:Function, focusWindow?:Function}} o.api
 * @param {{get:Function, set:Function}} o.store  the ids of the tabs opened this way
 * @returns {Promise<{tabId:number|null, reused:boolean}>}
 */
export async function openWorkbenchTab({ url, workbenchUrl, opener = null, limit = DEFAULT_TAB_LIMIT, api, store }) {
  const max = clampTabLimit(limit);
  let ids = await liveTabIds((await store.get()) || [], api, workbenchUrl);

  if (ids.length >= max) {
    const target = ids[0];
    try {
      const tab = await api.update(target, { url, active: true });
      if (api.focusWindow && tab && tab.windowId != null) await api.focusWindow(tab.windowId);
      await store.set([...ids.slice(1), target]); // it is the newest now
      return { tabId: target, reused: true };
    } catch (_) {
      ids = ids.filter((id) => id !== target); // it vanished while we asked: open a fresh one below
    }
  }

  const options = { url, active: true };
  if (opener && opener.index != null) options.index = opener.index + 1;
  if (opener && opener.id != null) options.openerTabId = opener.id;
  let tab;
  try {
    tab = await api.create(options);
  } catch (_) {
    // a browser that refuses `index` or `openerTabId` (the opener closed meanwhile): the plain way
    tab = await api.create({ url, active: true });
  }
  const tabId = tab && tab.id != null ? tab.id : null;
  if (tabId != null) await store.set([...ids, tabId].slice(-MAX_TAB_LIMIT));
  return { tabId, reused: false };
}
