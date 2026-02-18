// Content script injected into every page.  Its duties are:
//  - Locate login/email/password fields and fill them on request from the
//    background worker.
//  - Scrape login/profile/card details for saving on user request.
//  - Optionally trigger autofill on load or focus depending on user prefs.
//  - Send messages back to the background script when forms are submitted
//    so the extension can prompt the user to save updated credentials.

// Return all input and textarea elements on the page.
function allInputs() {
  return Array.from(document.querySelectorAll("input, textarea"));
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
function findLoginFields() {
  const nodes = allInputs().sort((a, b) => fieldScore(b) - fieldScore(a));
  const pass = nodes.find(n => n.type === "password") ||
               nodes.find(n => /pass|pwd/.test(`${n.name || ""} ${n.id || ""}`));
  const user = nodes.find(n => /email|user|login|identifier/.test(`${n.name || ""} ${n.id || ""} ${n.autocomplete || ""} ${n.placeholder || ""}`.toLowerCase())) ||
               nodes.find(n => n.type === "text");
  return { user, pass };
}

// Programmatically set the value of an input and fire input/change events.
function setValue(el, val) {
  if (!el) return;
  const v = val || "";
  if (el.value === v) return;
  el.value = v;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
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
    if (user && (user.value || "") === "") setValue(user, data.username || data.user || "");
    if (pass && (pass.value || "") === "") setValue(pass, data.password || data.pass || "");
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

// Safely send an autofill-first message to the background.  Checks
// whether the chrome.runtime API is still valid; catches errors like
// "Extension context invalidated".
function safeAutofillFirst() {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
    chrome.runtime.sendMessage({ type: "kq_autofill_first" }, () => {
      // consume runtime errors silently
      if (chrome.runtime && chrome.runtime.lastError) {
        /* no-op */
      }
    });
  } catch (e) {
    // ignore
  }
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
  const val = sel => (document.querySelector(sel)?.value || "");
  const number = val('input[autocomplete="cc-number"], input[name*="card" i][name*="number" i]');
  const name = val('input[autocomplete="cc-name"], input[name*="card" i][name*="name" i]');
  // Capture month and year separately if present
  let mm = val('input[autocomplete="cc-exp-month"], input[name*="exp" i][name*="month" i]');
  let yy = val('input[autocomplete="cc-exp-year"], input[name*="exp" i][name*="year" i]');
  // Check for combined expiry field
  const expField = document.querySelector('input[autocomplete="cc-exp"], input[name*="exp" i][name*="date" i], input[name*="expiry" i]');
  let expiry = val('input[autocomplete="cc-exp"], input[name*="exp" i][name*="date" i], input[name*="expiry" i]');
  // If combined expiry exists, parse mm and yy if not already set
  if (expField && expiry) {
    const m = String(expiry).match(/(\d{1,2})\s*[\/\-\s]?\s*(\d{2,4})/);
    if (m) {
      if (!mm) mm = m[1];
      if (!yy) yy = m[2];
    }
  }
  // Compose expiry string if missing
  if (!expiry && mm && yy) {
    const yy2 = String(yy).slice(-2);
    expiry = String(mm).padStart(2, '0') + '/' + yy2;
  }
  const cvc = val('input[autocomplete="cc-csc"], input[autocomplete="cc-cvc"], input[name*="cvc" i], input[name*="cvv" i]');
  const payload = {
    title: document.title || (number ? ("Card ••••" + String(number).slice(-4)) : "Card"),
    name: name,
    number: number,
    month: mm,
    year: yy,
    expiry: expiry,
    cvc: cvc,
    address1: val('input[autocomplete="address-line1"]'),
    address2: val('input[autocomplete="address-line2"]'),
    city: val('input[autocomplete="address-level2"]'),
    region: val('input[autocomplete="address-level1"]'),
    postal: val('input[autocomplete="postal-code"]'),
    country: val('select[autocomplete="country"], input[autocomplete="country"]')
  };
  return payload;
}

// Listen for messages from the background script.  All messages are
// synchronous: we call sendResponse immediately.  Async operations
// (e.g. remote fetch) should live in background.js.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "kq_fill_login") {
    const res = fillLogin(msg.data || {});
    if (res.ok) markFilled();
    sendResponse(res);
  }
  if (msg.type === "kq_scrape_login") sendResponse(scrapeLogin());
  if (msg.type === "kq_scrape_profile") sendResponse(scrapeProfile());
  if (msg.type === "kq_scrape_card") sendResponse(scrapeCard());
  if (msg.type === "kq_fill_profile") {
    const res = fillProfile(msg.data || {});
    sendResponse(res);
  }
  if (msg.type === "kq_fill_card") {
    const res = fillCard(msg.data || {});
    sendResponse(res);
  }
  return true;
});

// Request user preferences from storage and set up autofill triggers.
chrome.storage.local.get({ autoFillOnLoad: true, autoFillOnFocus: false }, cfg => {
  // Helper to safely send an autofill message.  Checks that the
  // extension context is still valid before calling chrome.runtime.
  function safeAutofill() {
    try {
      // In some rare cases (page unload, extension reload) chrome.runtime
      // becomes undefined; guard against that.
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
      chrome.runtime.sendMessage({ type: "kq_autofill_first" }, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          /* silence */
        }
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
    // Clear timeouts on unload to prevent invalid-context errors
    window.addEventListener('unload', () => {
      clearTimeout(timer1);
      clearTimeout(timer2);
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
  try {
    chrome.runtime.sendMessage(payload);
  } catch (e) {
    // ignore if no background listener
  }
}, true);