// Popup script.  Runs in the extension popup window and communicates
// with the background service worker and content scripts.

function qs(sel) { return document.querySelector(sel); }
let __kqTyping = false;
function isTyping() { return __kqTyping; }

// Update the status pill based on the bridge status and lock state.
function pill(state) {
  const el = qs("#status");
  el.classList.remove("ok", "locked");
  if (state === "ok") {
    el.textContent = "Connected";
    el.classList.add("ok");
  } else if (state === "locked") {
    el.textContent = "Connected (locked)";
    el.classList.add("locked");
  } else {
    el.textContent = "Offline";
  }
}

// Load configuration from storage and populate UI fields.  Return the
// configuration object.
async function loadCfg() {
  return new Promise(res => chrome.storage.local.get({ token: "", autoFillOnLoad: true, autoFillOnFocus: false, port: 8742 }, res));
}

async function refresh() {
  const cfg = await loadCfg();
  if (!isTyping()) {
    qs("#token").value = cfg.token || "";
  }
  qs("#port").value = cfg.port || 8742;
  qs("#footPort").textContent = cfg.port || 8742;
  qs("#autoLoad").checked = !!cfg.autoFillOnLoad;
  qs("#autoFocus").checked = !!cfg.autoFillOnFocus;
  chrome.runtime.sendMessage({ type: "kq_status" }, r => {
    if (!r || !r.ok) {
      pill("offline");
    } else {
      const locked = r.data && typeof r.data.locked === "boolean" ? r.data.locked : null;
      if (r.data && r.data.status === "ok") pill(locked ? "locked" : "ok"); else pill("offline");
    }
    // Show or hide gated sections based on whether a token is set
    const gated = document.querySelectorAll(".gated");
    gated.forEach(g => g.style.display = (cfg.token ? "" : "none"));
  });
  return cfg;
}

// Render a list of vault entries (title + username) into the UI.  Each
// entry gets a Fill button that sends the selection back to the
// background worker.
function renderChoices(list) {
  const box = qs("#choices");
  box.innerHTML = "";
  if (!list || !list.length) {
    box.classList.add("hidden");
    return;
  }
  list.forEach((e, idx) => {
    const div = document.createElement("div");
    div.className = "choice";
    const left = document.createElement("div");
    const primary = e.label || e.title || e.name || `Entry ${idx + 1}`;
    const meta = e.username || e.email || e.name || "";
    left.innerHTML = `<div><b>${primary}</b></div><div class="meta">${meta}</div>`;
    const btn = document.createElement("button");
    btn.textContent = "Fill";
    btn.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "kq_fill_choice", entry: e }, () => {});
    });
    div.append(left, btn);
    box.append(div);
  });
  box.classList.remove("hidden");
}

document.addEventListener("DOMContentLoaded", async () => {
  // Monitor token field for editing so we don’t overwrite user input when refreshing
  qs('#token').addEventListener('focus', () => { __kqTyping = true; });
  qs('#token').addEventListener('blur', () => { __kqTyping = false; });
  qs('#token').addEventListener('input', () => { __kqTyping = true; });
  qs('#token').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); qs('#saveToken').click(); } });

  await refresh();
  setInterval(() => { if (!isTyping()) refresh(); }, 4000);

  qs("#saveToken").addEventListener("click", () => {
    const token = qs("#token").value.trim();
    chrome.runtime.sendMessage({ type: "kq_set_token", token }, () => refresh());
  });
  qs("#clearToken").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "kq_clear_token" }, () => refresh());
  });
  qs("#savePort").addEventListener("click", () => {
    const port = parseInt(qs("#port").value || "8742", 10);
    chrome.runtime.sendMessage({ type: "kq_set_port", port }, () => refresh());
  });
  // When toggles change, update preferences in storage and background
  qs("#autoLoad").addEventListener("change", () => {
    const autoLoad = qs("#autoLoad").checked;
    const autoFocus = qs("#autoFocus").checked;
    chrome.runtime.sendMessage({ type: "kq_set_prefs", autoFillOnLoad: autoLoad, autoFillOnFocus: autoFocus });
  });
  qs("#autoFocus").addEventListener("change", () => {
    const autoLoad = qs("#autoLoad").checked;
    const autoFocus = qs("#autoFocus").checked;
    chrome.runtime.sendMessage({ type: "kq_set_prefs", autoFillOnLoad: autoLoad, autoFillOnFocus: autoFocus });
  });
    qs("#openDemo").addEventListener("click", async () => {
        window.open("https://ajh19.github.io/kq-test-pages/", "_blank");
    });

  qs("#fillNow").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "kq_autofill_first" }, () => {});
  });
  qs("#chooseFill").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "kq_list_matches" }, (r) => {
      renderChoices(r && r.entries || []);
    });
  });
  qs("#openPwgen").addEventListener("click", () => chrome.runtime.sendMessage({ type: "kq_show_pwgen" }));
  qs("#genHere").addEventListener("click", () => {
    const options = {
      length: parseInt(qs("#len").value || "20", 10),
      use_symbols: qs("#symbols").checked,
      avoid_ambiguous: qs("#ambig").checked
    };
    chrome.runtime.sendMessage({ type: "kq_gen_pw", options }, (r) => {
      const pw = r && r.json && r.json.password || "";
      qs("#pwOut").value = pw;
      if (pw) navigator.clipboard.writeText(pw).catch(() => {});
    });
  });

  // Helper to scrape page via content script; returns {} if no content script
  async function scrape(type) {
    return new Promise(resolve => {
      chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
        const id = tabs?.[0]?.id;
        if (!id) return resolve({});
        chrome.tabs.sendMessage(id, { type }, res => {
          if (chrome.runtime.lastError) {
            resolve({});
            return;
          }
          resolve(res || {});
        });
      });
    });
  }
  qs("#saveLogin").addEventListener("click", async () => {
    const data = await scrape("kq_scrape_login");
    chrome.runtime.sendMessage({ type: "kq_save_login", payload: data });
  });
  qs("#saveCard").addEventListener("click", async () => {
    const data = await scrape("kq_scrape_card");
    chrome.runtime.sendMessage({ type: "kq_save_card", payload: data });
  });
  qs("#saveProfile").addEventListener("click", async () => {
    const data = await scrape("kq_scrape_profile");
    chrome.runtime.sendMessage({ type: "kq_save_profile", payload: data });
  });
});