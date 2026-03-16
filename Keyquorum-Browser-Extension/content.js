
function kqFieldEmpty(el){
  try{
    if(!el) return false;
    if(el.disabled || el.readOnly) return false;
    const v = (el.value || "").trim();
    return v === "";
  }catch{
    return false;
  }
}

// Content script injected into every page.  Its duties are:
//  - Locate login/email/password fields and fill them on request from the
//    background worker.
//  - Scrape login/profile/card details for saving on user request.
//  - Optionally trigger autofill on load or focus depending on user prefs.
//  - Send messages back to the background script when forms are submitted
//    so the extension can prompt the user to save updated credentials.

// Return all input and textarea elements on the page, including open shadow roots.
function allInputs(root = document) {
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    try {
      if (node.querySelectorAll) {
        node.querySelectorAll("input, textarea").forEach(el => {
          if (!seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        });
      }
    } catch (e) {}
    const elems = node.querySelectorAll ? node.querySelectorAll('*') : [];
    for (const el of elems) {
      if (el && el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(root);
  return out;
}

// Simple heuristic to rank fields.  Password fields are weighted higher.
function fieldScore(el) {
  const s = `${el.name || ""} ${el.id || ""} ${el.autocomplete || ""} ${el.placeholder || ""}`.toLowerCase();
  let score = 0;
  if (/user|login|email|identifier/.test(s)) score += 3;
  if (/pass|pwd/.test(s)) score += 5;
  if (el.type === "password") score += 6;
  if (el.type === "email") score += 2;
  return score;
}

// Find the most likely username/email and password fields on the page.
function isVisibleInput(el) {
  if (!el) return false;
  if (el.type === "hidden") return false;
  if (el.hidden) return false;
  if (el.disabled || el.readOnly) return false;

  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;

  // Not rendered / not in layout
  if (!el.getClientRects || el.getClientRects().length === 0) return false;

  return true;
}

function findLoginFields() {
  const nodes = allInputs().filter(isVisibleInput).sort((a, b) => fieldScore(b) - fieldScore(a));
  const pass = nodes.find(n => String(n.type || '').toLowerCase() === "password") ||
               nodes.find(n => /pass|pwd|secret/.test(`${n.name || ""} ${n.id || ""} ${n.autocomplete || ""}`.toLowerCase()));

  const userHints = /email|user|login|identifier|account|member|customer|mail/;
  const textLike = n => {
    const t = String(n.type || '').toLowerCase();
    return !t || ["text", "email", "search", "tel", "url"].includes(t);
  };
  let user = nodes.find(n => userHints.test(`${n.name || ""} ${n.id || ""} ${n.autocomplete || ""} ${n.placeholder || ""} ${n.getAttribute?.('aria-label') || ""}`.toLowerCase()));
  if (!user) {
    const candidates = nodes.filter(n => textLike(n));
    if (pass) {
      const passRect = pass.getBoundingClientRect();
      user = candidates.find(n => {
        const r = n.getBoundingClientRect();
        return r.top <= passRect.top + 160 && Math.abs(r.left - passRect.left) < 500;
      });
    }
    user = user || candidates[0] || null;
  }
  return { user: user || null, pass: pass || null };
}

// Programmatically set the value of an input and fire input/change events.
function setValue(el, val) {
  if (!el) return;
  const v = val || "";
  if (el.value === v) return;
  try { el.focus({ preventScroll: true }); } catch (e) {}
  try {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && typeof desc.set === "function") {
      desc.set.call(el, v);
    } else {
      el.value = v;
    }
  } catch (e) {
    el.value = v;
  }
  try { el.setAttribute('value', v); } catch (e) {}
  ["input", "change", "blur"].forEach(type => {
    try { el.dispatchEvent(new Event(type, { bubbles: true, composed: true })); } catch (e) {}
  });
}

// Fill contact/profile fields from a provided entry.  Similar to fillLogin,
// this function attempts to populate common form inputs based on
// autocomplete attributes and name/id heuristics.  It will not
// overwrite user input if the field already has a value.
function fillProfile(data) {
  // If entry is nested under profile key, unwrap it
  const p = data && data.profile ? data.profile : data;
  if (!p) return { ok: false, why: "no-profile" };
  try {
    // Helper: find first matching element among selectors and set value
    const fill = (selectors, value) => {
      if (!value) return;
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && (!el.value || el.value.trim() === "")) {
          setValue(el, value);
          return;
        }
      }
    };
    // Name/honorific
    fill([
      'input[name="title" i]',
      'select[name="title" i]',
      'input[autocomplete="honorific"]',
      'select[autocomplete="honorific"]'
    ], p.honorific || p.title || "");
    fill([
      'input[autocomplete="given-name"]',
      'input[name="first_name" i]',
      'input[name="firstname" i]',
      'input[name*="first" i]',
      'input[id*="first" i]'
    ], p.forename || p.first_name || p.firstname || "");
    fill([
      'input[name="middle_name" i]',
      'input[name="middlename" i]',
      'input[name*="middle" i]',
      'input[id*="middle" i]'
    ], p.middle || p.middlename || "");
    fill([
      'input[autocomplete="family-name"]',
      'input[name="last_name" i]',
      'input[name="lastname" i]',
      'input[name*="last" i]',
      'input[id*="last" i]',
      'input[name*="surname" i]',
      'input[id*="surname" i]'
    ], p.surname || p.lastname || p.last_name || "");
    // Contact
    fill([
      'input[type="email"]',
      'input[name="email" i]',
      'input[id*="email" i]',
      'input[autocomplete="email"]'
    ], p.email || "");
    fill([
      'input[type="tel"]',
      'input[name="phone" i]',
      'input[id*="phone" i]',
      'input[autocomplete="tel"]'
    ], p.phone || "");
    // Address
    fill([
      'input[autocomplete="address-line1"]',
      'input[name*="address1" i]',
      'input[id*="address1" i]',
      'input[name*="street" i]',
      'input[id*="street" i]'
    ], p.address1 || "");
    fill([
      'input[autocomplete="address-line2"]',
      'input[name*="address2" i]',
      'input[id*="address2" i]'
    ], p.address2 || "");
    fill([
      'input[autocomplete="address-level2"]',
      'input[name*="city" i]',
      'input[id*="city" i]'
    ], p.city || "");
    fill([
      'input[autocomplete="address-level1"]',
      'input[name*="state" i]',
      'input[name*="region" i]',
      'input[id*="state" i]',
      'input[id*="region" i]'
    ], p.region || "");
    fill([
      'input[autocomplete="postal-code"]',
      'input[name*="zip" i]',
      'input[name*="postcode" i]',
      'input[id*="zip" i]',
      'input[id*="postcode" i]'
    ], p.postal || "");
    fill([
      'select[autocomplete="country"]',
      'select[name*="country" i]',
      'input[autocomplete="country"]',
      'input[name*="country" i]'
    ], p.country || "");
    return { ok: true };
  } catch (e) {
    return { ok: false, why: String(e) };
  }
}

// Fill credit card/payment details from a provided entry.  Supports
// number, name, expiry (single or month/year), cvc and optional
// billing address fields.  Will not overwrite existing values.
function fillCard(data) {
  const c = data && data.card ? data.card : data;
  if (!c) return { ok: false, why: "no-card" };
  try {
    // Name on card
    const fillCardField = (selectors, value) => {
      if (!value) return;
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && (!el.value || el.value.trim() === "")) {
          setValue(el, value);
          return;
        }
      }
    };
    fillCardField([
      'input[autocomplete="cc-name"]',
      'input[name*="card" i][name*="name" i]',
      'input[id*="card" i][id*="name" i]'
    ], c.name || c.cardholder || "");
    // Card number
    fillCardField([
      'input[autocomplete="cc-number"]',
      'input[name*="card" i][name*="number" i]',
      'input[id*="card" i][id*="number" i]'
    ], c.number || "");
    // CVC / CVV
    fillCardField([
      'input[autocomplete="cc-csc"]',
      'input[autocomplete="cc-cvc"]',
      'input[name*="cvc" i]',
      'input[name*="cvv" i]',
      'input[id*="cvc" i]',
      'input[id*="cvv" i]'
    ], c.cvc || c.cvv || "");
    // Expiry: check single field first
    const expiryField = document.querySelector('input[autocomplete="cc-exp"], input[name*="exp" i][name*="date" i], input[name*="expiry" i]');
    let expiry = c.expiry || c.exp || "";
    let month = c.month || c.mm || c.exp_month || "";
    let year  = c.year || c.yy || c.exp_year || "";
    // If we only have month/year but not expiry string, compose it as MM/YY
    if (!expiry && month && year) {
      const yy = String(year).slice(-2);
      expiry = String(month).padStart(2, '0') + '/' + yy;
    } else if (expiry && (!month || !year)) {
      // Parse expiry like MM/YY or MM/YYYY
      const m = String(expiry).match(/(\d{1,2})\s*[\/\-\s]?\s*(\d{2,4})/);
      if (m) {
        month = m[1];
        year = m[2];
      }
    }
    if (expiryField) {
      if (!expiryField.value) setValue(expiryField, expiry);
    } else {
      // Fill separate month and year fields
      fillCardField([
        'input[autocomplete="cc-exp-month"]',
        'input[name*="exp" i][name*="month" i]',
        'input[id*="exp" i][id*="month" i]'
      ], month || "");
      fillCardField([
        'input[autocomplete="cc-exp-year"]',
        'input[name*="exp" i][name*="year" i]',
        'input[id*="exp" i][id*="year" i]'
      ], year || "");
    }
    // Billing address if present
    const addr = {
      address1: data.address1 || data.address_line1 || data.address || "",
      address2: data.address2 || "",
      city: data.city || "",
      region: data.region || "",
      postal: data.postal || "",
      country: data.country || ""
    };
    // Use the same helper as fillProfile for addresses
    const fillAddr = (selectors, value) => {
      if (!value) return;
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && (!el.value || el.value.trim() === "")) {
          setValue(el, value);
          return;
        }
      }
    };
    fillAddr([
      'input[autocomplete="address-line1"]',
      'input[name*="address1" i]',
      'input[name*="billing" i][name*="address" i]',
      'input[id*="address1" i]'
    ], addr.address1);
    fillAddr([
      'input[autocomplete="address-line2"]',
      'input[name*="address2" i]',
      'input[id*="address2" i]'
    ], addr.address2);
    fillAddr([
      'input[autocomplete="address-level2"]',
      'input[name*="city" i]',
      'input[id*="city" i]'
    ], addr.city);
    fillAddr([
      'input[autocomplete="address-level1"]',
      'input[name*="state" i]',
      'input[name*="region" i]',
      'input[id*="state" i]',
      'input[id*="region" i]'
    ], addr.region);
    fillAddr([
      'input[autocomplete="postal-code"]',
      'input[name*="zip" i]',
      'input[name*="postcode" i]',
      'input[id*="zip" i]',
      'input[id*="postcode" i]'
    ], addr.postal);
    fillAddr([
      'select[autocomplete="country"]',
      'select[name*="country" i]',
      'input[autocomplete="country"]',
      'input[name*="country" i]'
    ], addr.country);
    return { ok: true };
  } catch (e) {
    return { ok: false, why: String(e) };
  }
}
// Fill username/password fields from a provided entry.  Do not overwrite
// existing user input.
function fillLogin(data) {
  const { user, pass } = findLoginFields();
  let ok = false;
  let why = "";
  try {
    const userVal = data.username || data.user || data.email || data.login || "";
    const passVal = data.password || data.pass || data.secret || "";
    if (user && (user.value || "") === "") setValue(user, userVal);
    if (pass && (pass.value || "") === "") setValue(pass, passVal);
    ok = !!(user || pass);
    if (!ok) why = "no-fields";
  } catch (e) {
    ok = false;
    why = String(e);
  }
  return { ok, why };
}

// Track when we last filled to avoid repeated auto-fills on dynamic pages.
if (!window.__kq_fill_guard) window.__kq_fill_guard = { ts: 0 };
function canFillNow() {
  const now = Date.now();
  if (now - window.__kq_fill_guard.ts < 8000) return false;
  const { user, pass } = findLoginFields();
  const emptyUser = !user || (user.value || "").length === 0;
  const emptyPass = !pass || (pass.value || "").length === 0;
  // Fill if password empty or both empty
  return emptyPass || (emptyUser && emptyPass);
}
function markFilled() {
  window.__kq_fill_guard.ts = Date.now();
}

function kqRuntimeAlive() {
  try {
    return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
  } catch (e) {
    return false;
  }
}

function safeSendMessage(message, cb) {
  try {
    if (!kqRuntimeAlive()) {
      if (typeof cb === 'function') cb(null, 'runtime-unavailable');
      return false;
    }
    chrome.runtime.sendMessage(message, (res) => {
      let err = null;
      try {
        err = chrome.runtime && chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
      } catch (e) {
        err = String(e);
      }
      if (typeof cb === 'function') cb(res, err);
    });
    return true;
  } catch (e) {
    if (typeof cb === 'function') cb(null, String(e));
    return false;
  }
}

// Safely send an autofill-first message to the background.  Checks
// whether the chrome.runtime API is still valid; catches errors like
// "Extension context invalidated".
function safeAutofillFirst() {
  safeSendMessage({ type: "kq_autofill_first" }, () => {
    /* no-op */
  });
}

// Collect the current page’s login details for saving.  Includes page title
// and origin for context.
function scrapeLogin() {
  // More robust scraping: first try common selectors to locate the password and username fields.
  const pass = document.querySelector('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"]');
  let user = document.querySelector('input[type="email"], input[name*="user" i], input[name*="login" i], input[name*="mail" i], input[id*="user" i], input[id*="login" i], input[autocomplete="username"]');
  if (!user) {
    // Fallback: pick a text-like input near the password field (within ~80px) or the first text input.
    const textFields = Array.from(document.querySelectorAll('input[type="text"], input:not([type])'));
    if (pass) {
      user = textFields.find(el => el.offsetTop <= pass.offsetTop + 80);
    }
    if (!user && textFields.length > 0) user = textFields[0];
  }
  return {
    title: document.title || "",
    username: user ? (user.value || "") : "",
    password: pass ? (pass.value || "") : "",
    url: location.href,
    origin: location.origin
  };
}

// Collect basic profile/contact details.  This uses common autocomplete
// attributes to find relevant fields.
function scrapeProfile() {
  const val = sel => {
    const el = document.querySelector(sel);
    return (el && el.value) ? el.value : "";
  };
  const payload = {
    entryTitle: document.title || "",
    honorific: val('select[name*="title" i], select[autocomplete="honorific"], input[name*="title" i]'),
    forename: val('input[autocomplete="given-name"], input[name="first_name" i], input[name="firstname" i], input[name*="first" i]'),
    middle: val('input[name="middle_name" i], input[name*="middle" i], input[id*="middle" i]'),
    surname: val('input[autocomplete="family-name"], input[name="last_name" i], input[name="lastname" i], input[name*="last" i], input[name*="surname" i]'),
    email: val('input[type="email"], input[name="email" i], input[id*="email" i]'),
    phone: val('input[type="tel"], input[name="phone" i], input[id*="phone" i], input[autocomplete="tel"]'),
    address1: val('input[autocomplete="address-line1"], input[name*="address1" i], input[name*="street" i][name*="1" i]'),
    address2: val('input[autocomplete="address-line2"], input[name*="address2" i], input[name*="street" i][name*="2" i]'),
    city: val('input[autocomplete="address-level2"], input[name*="city" i], input[id*="city" i]'),
    region: val('input[autocomplete="address-level1"], input[name*="state" i], input[name*="province" i], input[name*="region" i], input[id*="state" i], input[id*="region" i]'),
    postal: val('input[autocomplete="postal-code"], input[name*="zip" i], input[name*="postcode" i], input[id*="zip" i], input[id*="postcode" i]'),
    country: val('select[autocomplete="country"], select[name*="country" i], input[autocomplete="country"], input[name*="country" i]')
  };
  // Fallback: if address1 is empty, try to locate generic address/street fields
  if (!payload.address1) {
    try {
      const addrInputs = Array.from(document.querySelectorAll('input[name*="address" i], input[id*="address" i], input[name*="street" i], input[id*="street" i]'));
      if (addrInputs.length > 0) {
        const first = addrInputs[0];
        if (first && first.value) payload.address1 = first.value;
      }
      if (addrInputs.length > 1) {
        const second = addrInputs[1];
        if (second && second.value) payload.address2 = payload.address2 || second.value;
      }
    } catch (e) {}
  }
  // Broader heuristic: scan all inputs for address-like patterns.  This helps
  // capture "Street address line 1/2" fields that don't have autocomplete.
  try {
    const allInputs = Array.from(document.querySelectorAll('input'));
    let a1 = payload.address1 || "";
    let a2 = payload.address2 || "";
    for (const el of allInputs) {
      if (!el || !el.value) continue;
      const s = `${el.name || ""} ${el.id || ""} ${el.autocomplete || ""} ${el.placeholder || ""}`.toLowerCase();
      // Skip phone/email/city/region/postal fields already captured
      if (/email|phone|tel|city|county|town|region|state|province|postal|zip|country/.test(s)) continue;
      if (!a1 && /(address|street).*1|addr1|address\s*line\s*1|street\s*address|streetaddress|address\s*1/.test(s)) {
        a1 = el.value;
        continue;
      }
      if (!a2 && /(address|street).*2|addr2|address\s*line\s*2|street\s*address.*2|street2|address\s*2/.test(s)) {
        a2 = el.value;
        continue;
      }
    }
    if (!payload.address1 && a1) payload.address1 = a1;
    if (!payload.address2 && a2) payload.address2 = a2;
  } catch (e) {}
  return payload;
}

// Collect payment card details.
function scrapeCard() {
  const q = (...sels) => {
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  };
  const val = (...sels) => {
    const el = q(...sels);
    return (el && typeof el.value !== 'undefined') ? String(el.value || '').trim() : '';
  };
  const selectVal = (...sels) => {
    const el = q(...sels);
    if (!el) return '';
    const raw = typeof el.value !== 'undefined' ? String(el.value || '').trim() : '';
    if (raw) return raw;
    try {
      const opt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      return opt ? String(opt.value || opt.text || '').trim() : '';
    } catch (e) {
      return '';
    }
  };

  const number = val(
    'input[autocomplete="cc-number"]',
    'input[name*="card" i][name*="number" i]',
    'input[id*="card" i][id*="number" i]',
    'input[name*="ccnum" i]',
    'input[id*="ccnum" i]'
  );
  const name = val(
    'input[autocomplete="cc-name"]',
    'input[name*="cardholder" i]',
    'input[id*="cardholder" i]',
    'input[name*="name on card" i]',
    'input[id*="name on card" i]',
    'input[name*="card" i][name*="name" i]',
    'input[id*="card" i][id*="name" i]'
  );

  let mm = val(
    'input[autocomplete="cc-exp-month"]',
    'input[name*="exp" i][name*="month" i]',
    'input[id*="exp" i][id*="month" i]'
  ) || selectVal(
    'select[autocomplete="cc-exp-month"]',
    'select[name*="exp" i][name*="month" i]',
    'select[id*="exp" i][id*="month" i]'
  );

  let yy = val(
    'input[autocomplete="cc-exp-year"]',
    'input[name*="exp" i][name*="year" i]',
    'input[id*="exp" i][id*="year" i]'
  ) || selectVal(
    'select[autocomplete="cc-exp-year"]',
    'select[name*="exp" i][name*="year" i]',
    'select[id*="exp" i][id*="year" i]'
  );

  const expField = q(
    'input[autocomplete="cc-exp"]',
    'input[name*="exp" i][name*="date" i]',
    'input[name*="expiry" i]',
    'input[id*="expiry" i]'
  );
  let expiry = expField ? String(expField.value || '').trim() : '';
  if (expField && expiry) {
    const m = String(expiry).match(/(\d{1,2})\s*[\/\-\s]?\s*(\d{2,4})/);
    if (m) {
      if (!mm) mm = m[1];
      if (!yy) yy = m[2];
    }
  }
  if (!expiry && mm && yy) {
    const yy2 = String(yy).slice(-2);
    expiry = String(mm).padStart(2, '0') + '/' + yy2;
  }

  const cvc = val(
    'input[autocomplete="cc-csc"]',
    'input[autocomplete="cc-cvc"]',
    'input[name*="cvc" i]',
    'input[name*="cvv" i]',
    'input[name*="security" i][name*="code" i]',
    'input[name*="csc" i]',
    'input[id*="cvc" i]',
    'input[id*="cvv" i]',
    'input[id*="security" i][id*="code" i]',
    'input[id*="csc" i]'
  );

  const payload = {
    title: document.title || (number ? ('Card ••••' + String(number).replace(/\D+/g, '').slice(-4)) : 'Card'),
    name: name,
    number: number,
    month: mm,
    year: yy,
    expiry: expiry,
    cvc: cvc,
    address1: val('input[autocomplete="address-line1"]', 'input[name*="billing" i][name*="address" i]', 'input[name*="address1" i]'),
    address2: val('input[autocomplete="address-line2"]', 'input[name*="address2" i]'),
    city: val('input[autocomplete="address-level2"]', 'input[name*="city" i]'),
    region: val('input[autocomplete="address-level1"]', 'input[name*="state" i]', 'input[name*="province" i]', 'input[name*="region" i]'),
    postal: val('input[autocomplete="postal-code"]', 'input[name*="zip" i]', 'input[name*="postcode" i]'),
    country: selectVal('select[autocomplete="country"]', 'select[name*="country" i]') || val('input[autocomplete="country"]', 'input[name*="country" i]')
  };
  return payload;
}



// --- Inline assist menu -------------------------------------------------
let __kqMenu = null;
let __kqMenuState = { anchor: null, kind: "", items: [] };

function kqSend(msg) {
  return new Promise(resolve => {
    safeSendMessage(msg, (res, err) => {
      if (err) return resolve({ ok: false, error: err });
      resolve(res || {});
    });
  });
}

function lowerFieldMeta(el) {
  return `${el?.name || ""} ${el?.id || ""} ${el?.autocomplete || ""} ${el?.placeholder || ""} ${el?.getAttribute?.('aria-label') || ""}`.toLowerCase();
}
function isPasswordField(el) {
  return !!el && String(el.type || '').toLowerCase() === 'password';
}
function isLoginLikeField(el) {
  if (!el) return false;
  if (isPasswordField(el)) return true;
  const s = lowerFieldMeta(el);
  return /email|user|login|identifier|account|member|customer|mail/.test(s);
}
function isProfileField(el) {
  if (!el) return false;
  const s = lowerFieldMeta(el);
  return /title|first|last|surname|family|address|street|city|town|region|state|province|county|country|postcode|postal|zip|phone|tel|company/.test(s);
}
function isCardField(el) {
  if (!el) return false;
  const s = lowerFieldMeta(el);
  return /cc-|card|cvc|cvv|expiry|exp|billing/.test(s);
}
function formContextFor(anchor) {
  const form = anchor?.form || anchor?.closest?.('form') || document;
  const fields = Array.from((form.querySelectorAll ? form.querySelectorAll('input, select, textarea') : []) || []).filter(isVisibleInput);
  const metas = fields.map(lowerFieldMeta);
  const joined = metas.join(' ');
  const passwordCount = fields.filter(isPasswordField).length;
  const loginScore = metas.filter(s => /email|user|login|identifier|account|member|customer|mail/.test(s)).length + (passwordCount ? 3 : 0);
  const profileScore = metas.filter(s => /title|first|last|surname|family|address|street|city|town|region|state|province|county|country|postcode|postal|zip|phone|tel|company/.test(s)).length;
  const cardScore = metas.filter(s => /cc-|card|cvc|cvv|expiry|exp|billing/.test(s)).length;
  const bodyText = `${document.title || ''} ${location.pathname || ''} ${joined}`.toLowerCase();

  if (cardScore >= 2) return 'card';
  if (profileScore >= 2 && passwordCount === 0) return 'profile';
  if (/profile|address|checkout|billing|shipping|contact details|account details/.test(bodyText) && profileScore >= 1 && passwordCount === 0) return 'profile';
  if (/payment|card|checkout/.test(bodyText) && cardScore >= 1) return 'card';
  if (looksLikeRegistrationContext(anchor)) return 'login';
  if (passwordCount > 0 || loginScore > profileScore) return 'login';
  if (profileScore > 0) return 'profile';
  if (cardScore > 0) return 'card';
  if (isPasswordField(anchor)) return 'login';
  if (isProfileField(anchor)) return 'profile';
  if (isCardField(anchor)) return 'card';
  if (isLoginLikeField(anchor)) return 'login';
  return '';
}
function looksLikeRegistrationContext(el) {
  const form = el?.form || document;
  const pwds = Array.from((form.querySelectorAll ? form.querySelectorAll('input[type="password"]') : []) || []).filter(isVisibleInput);
  if (pwds.length >= 2) return true;
  const bodyText = `${document.title || ''} ${location.pathname || ''}`.toLowerCase();
  if (/sign.?up|register|create account|new account|join|forgot|reset password|change password|set password|new password/.test(bodyText)) return true;
  const passMeta = lowerFieldMeta(el);
  return /new-password|confirm|repeat|reset|forgot|change/.test(passMeta);
}
function sameLogin(a, b) {
  const au = String(a?.username || a?.email || '').trim().toLowerCase();
  const bu = String(b?.username || b?.email || '').trim().toLowerCase();
  const ap = String(a?.password || '').trim();
  const bp = String(b?.password || '').trim();
  return !!au && au === bu && !!ap && ap === bp;
}
function hasProfileData(p) {
  if (!p) return false;
  const strong = [p.forename, p.surname, p.email, p.phone, p.address1, p.city, p.postal].filter(v => String(v || '').trim());
  const weak = [p.country, p.honorific, p.address2, p.region].filter(v => String(v || '').trim());
  return strong.length >= 2 || (strong.length >= 1 && weak.length >= 2);
}
function hasCardData(c) {
  return !!String(c?.number || '').replace(/\D+/g, '');
}
function profileLabel(p) {
  const bits = [p.entryTitle || p.title, [p.forename, p.surname].filter(Boolean).join(' ').trim(), p.email, p.city].filter(v => String(v || '').trim());
  return { title: bits[0] || 'Webfill profile', sub: bits.slice(1).join(' • ') || 'Profile details' };
}
function cardLabel(c) {
  const last4 = String(c.number || '').replace(/\D+/g, '').slice(-4);
  return { title: c.title || (last4 ? `Card •••• ${last4}` : 'Payment card'), sub: [c.name, c.expiry || ([c.month, c.year].filter(Boolean).join('/'))].filter(Boolean).join(' • ') || 'Payment details' };
}
function ensureMenu() {
  if (__kqMenu && document.body.contains(__kqMenu)) return __kqMenu;
  const box = document.createElement('div');
  box.id = 'kq-inline-menu';
  box.style.cssText = [
    'position:fixed','z-index:2147483647','min-width:280px','max-width:360px','background:#03102a','color:#fff',
    'border:1px solid rgba(255,255,255,0.12)','border-radius:16px','box-shadow:0 14px 36px rgba(0,0,0,0.35)','padding:12px'
  ].join(';');
  document.body.appendChild(box);
  __kqMenu = box;
  return box;
}
function closeMenu() {
  if (__kqMenu && __kqMenu.parentNode) __kqMenu.parentNode.removeChild(__kqMenu);
  __kqMenu = null;
  __kqMenuState = { anchor: null, kind: '', items: [] };
}

let __kqInlineRetryTimer = 0;
function scheduleInlineMenuRetry(anchor){
  try { clearTimeout(__kqInlineRetryTimer); } catch (e) {}
  if (!(anchor instanceof HTMLInputElement || anchor instanceof HTMLTextAreaElement || anchor instanceof HTMLSelectElement)) return;
  __kqInlineRetryTimer = setTimeout(() => {
    if (document.activeElement === anchor) showInlineMenu(anchor);
  }, 600);
}

function positionMenu(anchor) {
  const box = ensureMenu();
  const r = anchor.getBoundingClientRect();
  let top = r.bottom + 8;
  let left = r.left;
  requestAnimationFrame(() => {
    const bw = box.offsetWidth || 320;
    const bh = box.offsetHeight || 160;
    if (left + bw > window.innerWidth - 12) left = Math.max(12, window.innerWidth - bw - 12);
    if (top + bh > window.innerHeight - 12) top = Math.max(12, r.top - bh - 8);
    box.style.top = `${Math.round(top)}px`;
    box.style.left = `${Math.round(left)}px`;
  });
}
function actionRow(title, sub, onClick, accent = '') {
  const row = document.createElement('button');
  row.type = 'button';
  row.style.cssText = [
    'display:block','width:100%','text-align:left','background:' + (accent || 'rgba(255,255,255,0.02)'),
    'border:1px solid rgba(255,255,255,0.10)','border-radius:14px','padding:12px','margin-top:8px','cursor:pointer','color:#fff'
  ].join(';');
  row.innerHTML = `<div style="font-weight:700;font-size:14px;line-height:1.2;">${title}</div><div style="margin-top:4px;font-size:12px;opacity:.8;white-space:normal;word-break:break-word;">${sub || ''}</div>`;
  row.addEventListener('mousedown', e => e.preventDefault());
  row.addEventListener('click', async e => { e.preventDefault(); e.stopPropagation(); await onClick(); });
  return row;
}
async function fillFromFocused(entry, anchor) {
  if (isPasswordField(anchor)) {
    const { user, pass } = findLoginFields();
    const passVal = entry.password || entry.pass || entry.secret || '';
    const userVal = entry.username || entry.user || entry.email || entry.login || '';
    if (anchor && isPasswordField(anchor)) setValue(anchor, passVal);
    else if (pass) setValue(pass, passVal);
    if (user && !String(user.value || '').trim() && userVal) setValue(user, userVal);
    markFilled();
    return { ok: true };
  }
  const res = fillLogin(entry || {});
  if (res.ok) markFilled();
  return res;
}
async function saveCurrentLogin(anchor, matches) {
  const data = scrapeLogin();
  const username = String(data.username || '').trim();
  const password = String(data.password || '').trim();
  if (!password || !username) return;
  const existing = (matches || []).some(m => sameLogin({ username, password }, m));
  if (existing) return;
  await kqSend({ type: 'kq_save_login', payload: data });
  closeMenu();
}
async function saveCurrentProfile() {
  const payload = scrapeProfile();
  if (!hasProfileData(payload)) return;
  await kqSend({ type: 'kq_save_profile', payload });
  closeMenu();
}
async function saveCurrentCard() {
  const payload = scrapeCard();
  if (!hasCardData(payload)) return;
  await kqSend({ type: 'kq_save_card', payload });
  closeMenu();
}
async function generatePasswordHere(anchor) {
  let res = await kqSend({ type: 'kq_gen_pw', options: { length: 20, use_symbols: true, avoid_ambiguous: false } });
  let pw = res?.json?.password || res?.password || '';
  if (!pw) {
    res = await kqSend({ type: 'kq_gen_pw_local', options: { length: 20, use_symbols: true, avoid_ambiguous: false } });
    pw = res?.password || '';
  }
  if (!pw) return;
  const form = anchor?.form || document;
  const pwds = Array.from((form.querySelectorAll ? form.querySelectorAll('input[type="password"]') : []) || []).filter(isVisibleInput);
  if (pwds.length) {
    pwds.forEach((el, idx) => { if (idx < 2 || !String(el.value || '').trim()) setValue(el, pw); });
  } else if (anchor) {
    setValue(anchor, pw);
  }
  const login = scrapeLogin();
  if ((login.username || login.email) && pw) {
    await kqSend({ type: 'kq_save_login', payload: { ...login, password: pw, origin: location.origin, url: location.href } });
  } else if (pw) {
    await kqSend({ type: 'kq_detect_login_submission', payload: { ...login, password: pw, origin: location.origin, url: location.href } });
  }
  closeMenu();
}
async function showInlineMenu(anchor) {
  if (!anchor || !isVisibleInput(anchor)) return;
  const context = formContextFor(anchor);
  const isLogin = context === 'login';
  const isCard = context === 'card';
  const isProfile = context === 'profile';
  if (!isLogin && !isCard && !isProfile) { closeMenu(); return; }

  const box = ensureMenu();
  box.innerHTML = '';
  __kqMenuState.anchor = anchor;
  const title = document.createElement('div');
  title.textContent = isCard ? 'Keyquorum card details' : isProfile ? 'Keyquorum webfill' : 'Keyquorum matches';
  title.style.cssText = 'font-weight:700;font-size:14px;margin:2px 4px 6px 4px;';
  box.appendChild(title);

  if (isLogin) {
    const res = await kqSend({ type: 'kq_list_matches' });
    const matches = Array.isArray(res?.entries) ? res.entries : [];
    matches.slice(0, 8).forEach(entry => {
      box.appendChild(actionRow(entry.title || entry.url || 'Login', entry.username || entry.email || '', async () => {
        await fillFromFocused(entry, anchor);
        closeMenu();
      }));
    });
    const loginData = scrapeLogin();
    const regContext = isPasswordField(anchor) && (looksLikeRegistrationContext(anchor) || /forgot|reset|change password|set password|new password/.test((document.title||'') + ' ' + (location.pathname||''))); 
    const canSave = String(loginData.username || loginData.email || '').trim() && String(loginData.password || '').trim() && !(matches || []).some(m => sameLogin(loginData, m));
    if (isPasswordField(anchor)) {
      box.appendChild(actionRow(regContext ? 'Generate secure password' : 'Use generated password', regContext ? 'Create a strong password and fill the new-password field(s).' : 'Create a strong password for this field and save it with the site if a username is present.', async () => {
        await generatePasswordHere(anchor);
      }, '#0f5132'));
    }
    if (canSave) {
      box.appendChild(actionRow('Save to Keyquorum Vault', `${loginData.username || loginData.email} • ${location.host}`, async () => {
        await saveCurrentLogin(anchor, matches);
      }, '#0f5132'));
    }
  }

  if (isProfile) {
    const res = await kqSend({ type: 'kq_list_profiles' });
    const profiles = Array.isArray(res?.entries) ? res.entries : Array.isArray(res?.profiles) ? res.profiles : [];
    profiles.slice(0, 8).forEach(p => {
      const lbl = profileLabel(p.profile ? p.profile : p);
      box.appendChild(actionRow(lbl.title, lbl.sub, async () => {
        const data = p.profile ? p : { profile: p };
        await kqSend({ type: 'kq_fill_profile_entry', entry: data });
        closeMenu();
      }));
    });
    const payload = scrapeProfile();
    if (hasProfileData(payload)) {
      box.appendChild(actionRow('Save webfill to vault', `${payload.forename || ''} ${payload.surname || ''}`.trim() || payload.email || location.host, async () => {
        await saveCurrentProfile();
      }, '#0f5132'));
    }
  }

  if (isCard) {
    const res = await kqSend({ type: 'kq_list_cards' });
    const cards = Array.isArray(res?.entries) ? res.entries : Array.isArray(res?.cards) ? res.cards : [];
    cards.slice(0, 8).forEach(c => {
      const lbl = cardLabel(c.card ? c.card : c);
      box.appendChild(actionRow(lbl.title, lbl.sub, async () => {
        const data = c.card ? c : { card: c };
        await kqSend({ type: 'kq_fill_card_entry', entry: data });
        closeMenu();
      }));
    });
    const payload = scrapeCard();
    if (hasCardData(payload)) {
      const last4 = String(payload.number || '').replace(/\D+/g, '').slice(-4);
      box.appendChild(actionRow('Save payment details to vault', last4 ? `Card •••• ${last4}` : 'Payment card', async () => {
        await saveCurrentCard();
      }, '#0f5132'));
    }
  }

  if (!box.children.length || box.children.length === 1) {
    closeMenu();
    return;
  }
  positionMenu(anchor);
}

document.addEventListener('focusin', (e) => {
  const t = e.target;
  if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) return;
  setTimeout(() => { showInlineMenu(t); scheduleInlineMenuRetry(t); }, 80);
}, true);
document.addEventListener('click', (e) => {
  const t = e.target;
  if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) return;
  setTimeout(() => { showInlineMenu(t); scheduleInlineMenuRetry(t); }, 40);
}, true);
document.addEventListener('pointerup', (e) => {
  const t = e.target;
  if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) return;
  setTimeout(() => { showInlineMenu(t); scheduleInlineMenuRetry(t); }, 50);
}, true);

document.addEventListener('mousedown', (e) => {
  if (__kqMenu && !__kqMenu.contains(e.target) && e.target !== __kqMenuState.anchor) closeMenu();
}, true);
window.addEventListener('scroll', () => { if (__kqMenuState.anchor) positionMenu(__kqMenuState.anchor); }, true);
window.addEventListener('resize', () => { if (__kqMenuState.anchor) positionMenu(__kqMenuState.anchor); }, true);



let __kqPendingSaveBanner = null;
function closePendingSaveBanner(){
  try { __kqPendingSaveBanner?.remove(); } catch (e) {}
  __kqPendingSaveBanner = null;
}
function showPendingSaveBanner(item){
  if (!item || !(item.password || '').trim()) return;
  closePendingSaveBanner();
  const box = document.createElement('div');
  __kqPendingSaveBanner = box;
  box.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;max-width:360px;background:#081226;color:#e5e7eb;border:1px solid #1f6f3e;border-radius:16px;box-shadow:0 12px 30px rgba(0,0,0,.35);padding:14px;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif';
  const title = document.createElement('div');
  title.style.cssText = 'font-weight:800;font-size:16px;margin-bottom:6px';
  title.textContent = 'Save detected login?';
  const meta = document.createElement('div');
  meta.style.cssText = 'color:#cbd5e1;margin-bottom:10px';
  const who = [item.username || item.email || '', item.origin || location.origin].filter(Boolean).join(' • ');
  meta.textContent = who || 'We detected a login for this site.';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
  const save = document.createElement('button');
  save.textContent = 'Save to vault';
  save.style.cssText = 'padding:9px 12px;border-radius:10px;border:1px solid #1f6f3e;background:#0f5132;color:#fff;font-weight:700;cursor:pointer';
  save.onclick = async () => {
    save.disabled = true;
    try {
      await kqSend({ type: 'kq_save_pending_login' });
      box.style.borderColor = '#1d4ed8';
      meta.textContent = 'Saved to Keyquorum Vault.';
      setTimeout(closePendingSaveBanner, 1200);
    } catch (e) {
      save.disabled = false;
      meta.textContent = 'Could not save right now. You can still use the popup.';
    }
  };
  const later = document.createElement('button');
  later.textContent = 'Not now';
  later.style.cssText = 'padding:9px 12px;border-radius:10px;border:1px solid #334155;background:#0b1220;color:#e5e7eb;font-weight:700;cursor:pointer';
  later.onclick = async () => { try { await kqSend({ type: 'kq_ignore_pending_login' }); } catch (e) {} closePendingSaveBanner(); };
  row.append(save, later);
  box.append(title, meta, row);
  document.documentElement.appendChild(box);
}
async function checkPendingSaveForThisOrigin(){
  try {
    const res = await kqSend({ type: 'kq_get_pending_login_for_origin', origin: location.origin });
    if (res && res.item) showPendingSaveBanner(res.item);
  } catch (e) {}
}

// Listen for messages from the background script.  All messages are
// synchronous: we call sendResponse immediately.  Async operations
// (e.g. remote fetch) should live in background.js.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "kq_fill_login") {
    const res = fillLogin(msg.data || {});
    if (res.ok) markFilled();
    sendResponse(res);
    return false;
  }
  if (msg.type === "kq_scrape_login") {
    sendResponse(scrapeLogin());
    return false;
  }
  if (msg.type === "kq_scrape_profile") {
    sendResponse(scrapeProfile());
    return false;
  }
  if (msg.type === "kq_scrape_card") {
    sendResponse(scrapeCard());
    return false;
  }
  if (msg.type === "kq_fill_profile") {
    const res = fillProfile(msg.data || {});
    sendResponse(res);
    return false;
  }
  if (msg.type === "kq_fill_card") {
    const res = fillCard(msg.data || {});
    sendResponse(res);
    return false;
  }
  if (msg.type === "kq_fill_profile_entry") {
    const res = fillProfile(msg.entry || msg.data || {});
    sendResponse(res);
    return false;
  }
  if (msg.type === "kq_fill_card_entry") {
    const res = fillCard(msg.entry || msg.data || {});
    sendResponse(res);
    return false;
  }
  sendResponse({ ok: false, why: "unknown-message" });
  return false;
});

// Request user preferences from storage and set up autofill triggers.
chrome.storage.local.get({ autoFillOnLoad: true, autoFillOnFocus: false }, cfg => {
  // Helper to safely send an autofill message.  Checks that the
  // extension context is still valid before calling chrome.runtime.
  function safeAutofill() {
    try {
      // In some rare cases (page unload, extension reload) chrome.runtime
      // becomes undefined; guard against that.
      if (!kqRuntimeAlive()) return;
      safeSendMessage({ type: "kq_autofill_first" }, () => {
        /* silence */
      });
    } catch (e) {
      // ignore errors like "Extension context invalidated"
    }
  }
  // On load: delay slightly to allow forms to render
  if (cfg.autoFillOnLoad) {
    const timer1 = setTimeout(() => {
      if (canFillNow()) safeAutofill();
    }, 800);
    // Retry after 2.5s in case forms load late
    const timer2 = setTimeout(() => {
      if (canFillNow()) safeAutofill();
    }, 2500);
    // Clear timeouts when the page is being hidden/unloaded.
// Some sites set a Permissions Policy that forbids the 'unload' event,
// which causes console noise ("Permissions policy violation: unload is not allowed").
// Use 'pagehide' and 'visibilitychange' instead (both are widely allowed).
const _kq_clearTimers = () => {
  clearTimeout(timer1);
  clearTimeout(timer2);
};
window.addEventListener('pagehide', _kq_clearTimers, { once: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') _kq_clearTimers();
}, { once: true });
}
  // On focus: whenever user focuses an input, attempt autofill if fields are empty
  if (cfg.autoFillOnFocus) {
    let last = 0;
    document.addEventListener("focusin", e => {
      const now = Date.now();
      if (now - last < 1500) return;
      last = now;
      if (canFillNow()) safeAutofill();
    });
  }
});

// Watch for dynamically inserted forms (e.g. single-page apps).  For up
// to 5 seconds after page load, if a login form appears and fields are
// empty, trigger autofill.
(function () {
  checkPendingSaveForThisOrigin();
  window.addEventListener('pageshow', () => { setTimeout(checkPendingSaveForThisOrigin, 250); }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') setTimeout(checkPendingSaveForThisOrigin, 150);
  }, true);
  const start = Date.now();
  const observer = new MutationObserver(() => {
    if (Date.now() - start > 5000) {
      observer.disconnect();
      return;
    }
    const { user, pass } = findLoginFields();
    if ((user || pass) && canFillNow()) {
      safeAutofillFirst();
      observer.disconnect();
    }
  });
  observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
})();

// Intercept form submissions to capture credentials.  We notify the
// background script with a payload; the background can decide to prompt
// the user to save or update the entry.  This event fires even if the
// form submission is cancelled by the page.
document.addEventListener('submit', ev => {
  const form = ev.target;
  const pass = form.querySelector('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"]');
  if (!pass) return;
  let user = form.querySelector('input[type="email"], input[name*="user" i], input[name*="login" i], input[name*="mail" i], input[id*="user" i], input[id*="login" i], input[autocomplete="username"]');
  if (!user) {
    const textFields = Array.from(form.querySelectorAll('input[type="text"], input:not([type])'));
    user = textFields.find(el => el.offsetTop <= pass.offsetTop + 80);
  }
  const payload = {
    type: 'kq_form_submitted',
    host: location.host,
    origin: location.origin,
    url: location.href,
    username: user ? user.value || '' : '',
    password: pass.value || ''
  };
  safeSendMessage(payload, () => {
    // ignore if no background listener
  });
}, true);

// Detect login submissions and offer save through the popup.
(function setupSaveDetection(){
  let lastSent = 0;
  function maybeQueueSave(){
    try {
      const data = scrapeLogin();
      const now = Date.now();
      if (!data || !data.password) return;
      if (!(data.username || data.email)) return;
      if (now - lastSent < 4000) return;
      lastSent = now;
      safeSendMessage({ type: "kq_detect_login_submission", payload: data }, () => {
        /* ignore */
      });
    } catch (e) {
      // ignore detection failures
    }
  }

  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!form || !(form instanceof HTMLFormElement)) return;
    const pass = form.querySelector('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"]');
    if (!pass || !(pass.value || '').trim()) return;
    maybeQueueSave();
  }, true);

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (!t || t.tagName !== 'INPUT') return;
    if (e.key !== 'Enter') return;
    if (String(t.type || '').toLowerCase() !== 'password') return;
    maybeQueueSave();
  }, true);
})();
