// Keyquorum extension background/service worker
//
// This script runs in a dedicated worker context (MV3 service worker).
// It mediates between the extension UI/content scripts and the Keyquorum
// desktop bridge running on localhost.  Configuration (token, port and
// autofill preferences) are stored in chrome.storage.local.

const BRIDGE_HOST = "127.0.0.1";
let BRIDGE_PORT = 8742;

// Load persisted configuration.  Defaults ensure the extension is
// operational even before the user pairs it with the desktop app.
async function getCfg() {
  const cfg = await chrome.storage.local.get({
    token: "",
    autoFillOnLoad: true,
    autoFillOnFocus: false,
    port: 8742
  });
  BRIDGE_PORT = cfg.port || 8742;
  return cfg;
}

async function setCfg(obj) {
  await chrome.storage.local.set(obj);
  if (obj.port) BRIDGE_PORT = obj.port;
}

function base() {
  return `http://${BRIDGE_HOST}:${BRIDGE_PORT}`;
}

// Fetch bridge status.  Token is optional: without it the bridge
// responds with limited information.
async function getStatus(token) {
  try {
    const resp = await fetch(`${base()}/v1/status`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    const data = await resp.json().catch(() => ({}));
    return { ok: resp.ok, code: resp.status, data };
  } catch (e) {
    return { ok: false, code: 0, data: null };
  }
}

// Generic POST helper.  All bridge calls are JSON POSTs with
// appropriate headers.  The Origin header identifies this extension.
async function post(path, token, body) {
  const headers = {
    "Content-Type": "application/json",
    Origin: `chrome-extension://${chrome.runtime.id}`
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  try {
    const resp = await fetch(`${base()}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body || {})
    });
    const json = await resp.json().catch(() => ({}));
    return { status: resp.status, json };
  } catch (e) {
    return { status: 0, json: { error: String(e) } };
  }
}

async function queryForOrigin(token, origin) {
  return post("/v1/query", token, { origin });
}

// Fetch saved credit cards.  Returns an array of card objects (may be empty).
async function queryCards(token) {
  const headers = {
    Origin: `chrome-extension://${chrome.runtime.id}`
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  try {
    const resp = await fetch(`${base()}/v1/card`, { method: "GET", headers });
    const data = await resp.json().catch(() => ({}));
    const cards = data && (data.cards || data.data || data.entries) || [];
    return Array.isArray(cards) ? cards : [];
  } catch (e) {
    return [];
  }
}

// Fetch saved profiles (webfill entries).  Returns an array of profile objects.
async function queryProfiles(token) {
  const headers = {
    Origin: `chrome-extension://${chrome.runtime.id}`
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  try {
    const resp = await fetch(`${base()}/v1/webfill`, { method: "GET", headers });
    const data = await resp.json().catch(() => ({}));
    const profiles = data && (data.profiles || data.data || data.entries) || [];
    return Array.isArray(profiles) ? profiles : [];
  } catch (e) {
    return [];
  }
}
async function showPwgen(token) {
  return post("/v1/password-generator/show", token, {});
}
async function genPw(token, options) {
  return post("/v1/password-generator/generate", token, { options });
}

// Helpers to flatten profile and card structures before sending to the
// bridge.  These mirror the internal formats used by the desktop app.
function flattenProfile(p) {
  if (!p) return {};
  if (p.profile) {
    const pr = p.profile;
    return {
      entryTitle: p.entryTitle || p.recordTitle || p.title || "",
      honorific: pr.honorific || "",
      forename: pr.forename || pr.firstname || pr.first_name || "",
      middle: pr.middle || pr.middlename || pr.middleName || "",
      surname: pr.surname || pr.lastname || pr.last_name || "",
      email: pr.email || "",
      phone: pr.phone || "",
      address1: pr.address1 || "",
      address2: pr.address2 || "",
      city: pr.city || "",
      region: pr.region || "",
      postal: pr.postal || "",
      country: pr.country || ""
    };
  }
  return p;
}
function flattenCard(p) {
  if (!p) return {};
  if (p.card) {
    const c = p.card;
    return {
      title: p.title || "",
      name: c.name || c.cardholder || "",
      number: c.number || "",
      month: c.exp_month || c.month || "",
      year: c.exp_year || c.year || "",
      expiry: c.expiry || "",
      cvc: c.cvc || c.cvv || "",
      address1: p.address1 || "",
      address2: p.address2 || "",
      city: p.city || "",
      region: p.region || "",
      postal: p.postal || "",
      country: p.country || ""
    };
  }
  return p;
}

async function saveLogin(token, payload) {
  return post("/v1/save", token, payload);
}
async function saveProfile(token, payload) {
  return post("/v1/webfill", token, flattenProfile(payload));
}
async function saveCard(token, payload) {
  return post("/v1/card", token, flattenCard(payload));
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs?.[0];
}
async function sendContent(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// List matching vault entries for the current tab’s origin.  Returns
// { entries, origin, tabId }.  If no matches or the bridge refuses the
// request, entries will be an empty array.
async function listMatches() {
  const cfg = await getCfg();
  const tab = await activeTab();
  if (!tab?.url) return { entries: [], origin: "" };
  const origin = originOf(tab.url);
  // Get login entries for this origin
  const { status, json } = await queryForOrigin(cfg.token, origin);
  const list = json && (json.entries || json.matches || json.data || []);
  const logins = Array.isArray(list) ? list : [];
  let entries = [];
  if (logins && logins.length) {
    entries = logins;
  } else {
    const [cards, profiles] = await Promise.all([queryCards(cfg.token), queryProfiles(cfg.token)]);
    entries = [].concat(cards || [], profiles || []);
  }
  return { entries, origin, tabId: tab.id };
}
// Send a specific entry to the content script of the active tab to fill
// the login fields.  Returns the result from the content script ({ ok,
// why }).
async function fillSelected(entry) {
  const tab = await activeTab();
  if (!tab?.id) return { ok: false, why: "no-tab" };
  // Decide message type based on entry contents.  If the entry has
  // card or profile information, use dedicated fill messages.  Default
  // to login.
  let msgType = "kq_fill_login";
  if (entry && typeof entry === "object") {
    // Some bridges include nested objects; detect
    if (entry.card || entry.number || entry.cardholder) {
      msgType = "kq_fill_card";
    } else if (entry.profile || entry.forename || entry.firstname) {
      msgType = "kq_fill_profile";
    }
  }
  return await sendContent(tab.id, { type: msgType, data: entry });
}

// Throttle repeated autofill attempts.  We avoid hitting the bridge or
// repeatedly filling if the user reloads quickly.
const __kqThrottle = new Map();
async function autofillFirst() {
  const tab = await activeTab();
  const now = Date.now();
  const last = __kqThrottle.get(tab?.id) || 0;
  if (now - last < 3500) return { ok: false, why: "throttled" };
  __kqThrottle.set(tab?.id, now);
  const { entries } = await listMatches();
  if (entries.length === 0) return { ok: false, why: "no-entries" };
  return await fillSelected(entries[0]);
}

// On install, populate defaults and initialise settings (no context menu).  We use a
// version-specific flag in storage to avoid overwriting user prefs.
chrome.runtime.onInstalled.addListener(async () => {
  const e = await chrome.storage.local.get("installed_v50");
  if (!e.installed_v50) {
    await setCfg({ autoFillOnLoad: true, autoFillOnFocus: false, port: 8742 });
    await chrome.storage.local.set({ installed_v50: true });
  }
});


// Handle messages from the popup and content scripts.  We respond via
// sendResponse and return true to indicate asynchronous handling.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const cfg = await getCfg();
    switch (msg.type) {
      case "kq_status":
        sendResponse(await getStatus(cfg.token));
        break;
      case "kq_set_token": {
        const t = (msg.token || "").trim();
        await setCfg({ token: t });
        sendResponse(await getStatus(t));
        break;
      }
      case "kq_clear_token":
        await setCfg({ token: "" });
        sendResponse({ ok: true });
        break;
      case "kq_set_port": {
        const p = parseInt(msg.port, 10) || 8742;
        await setCfg({ port: p });
        sendResponse({ ok: true, port: p });
        break;
      }
      case "kq_set_prefs": {
        // update autoFillOnLoad/autoFillOnFocus
        await setCfg({ autoFillOnLoad: !!msg.autoFillOnLoad, autoFillOnFocus: !!msg.autoFillOnFocus });
        sendResponse({ ok: true });
        break;
      }
      case "kq_list_matches":
        sendResponse(await listMatches());
        break;
      case "kq_fill_choice":
        sendResponse(await fillSelected(msg.entry));
        break;
      case "kq_autofill_first":
        sendResponse(await autofillFirst());
        break;
      case "kq_show_pwgen":
        sendResponse(await showPwgen(cfg.token));
        break;
      case "kq_gen_pw":
        sendResponse(await genPw(cfg.token, msg.options || {}));
        break;
      case "kq_save_login": {
        const tab = await activeTab();
        const origin = tab?.url ? originOf(tab.url) : "";
        sendResponse(await saveLogin(cfg.token, { ...msg.payload, origin, url: tab?.url || "" }));
        break;
      }
      case "kq_save_profile":
        sendResponse(await saveProfile(cfg.token, msg.payload || {}));
        break;
      case "kq_save_card":
        sendResponse(await saveCard(cfg.token, msg.payload || {}));
        break;
      default:
        sendResponse({ ok: false, error: "unknown" });
        break;
    }
  })();
  return true;
});

// Local fallback password generator.  If the bridge cannot generate
// passwords, popup.js can call this via background.scripting to get a
// strong random string.  It respects length, symbol and ambiguity
// options.
function kq_localGenPw(options = {}) {
  const len = Math.min(64, Math.max(8, parseInt(options.length || 20, 10)));
  const useSymbols = !!options.use_symbols;
  const avoidAmbig = !!options.avoid_ambiguous;
  const lowers = "abcdefghijkmnopqrstuvwxyz" + (avoidAmbig ? "" : "l");
  const uppers = "ABCDEFGHJKLMNPQRSTUVWXYZ" + (avoidAmbig ? "" : "IO");
  const digits = avoidAmbig ? "23456789" : "0123456789";
  const symbols = `!@#$%^&*()-_=+[]{};:,.?/` + (avoidAmbig ? "" : `~"'\\|<>`);
  const pools = [lowers, uppers, digits].concat(useSymbols ? [symbols] : []);
  const all = pools.join("");
  if (!all) return "";
  const out = [];
  const pick = pool => {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return pool[Math.floor((a[0] / 0xffffffff) * pool.length)];
  };
  for (const p of pools) out.push(pick(p));
  while (out.length < len) out.push(pick(all));
  for (let i = out.length - 1; i > 0; i--) {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    const j = Math.floor((a[0] / 0xffffffff) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join("");
}