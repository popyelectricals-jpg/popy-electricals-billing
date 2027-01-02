/**
 * POPY ELECTRICALS — Mobile-First Billing, Inventory, Purchase, Ledger & Reports PWA (v2)
 */
(function () {
  "use strict";

  const DB = window.POPY_DB;
  const CRM = window.POPY_CRM;
  const CFG = window.POPY_CONFIG || {};
  let buyerFilter = "all"; // all | due
let supFilter = "all"; // all | due
let itemPageLimit = 40;
  const crmCtx = () => ({
    openModal,
    closeModal,
    showToast,
    openPhotoZoom,
    refresh: () => render(),
    openDocEdit: (kind, doc) => openDocEditor(kind, doc),
    openDocForParty: (partyType, party) => {
      if (partyType === "supplier") {
        openDocEditor("purchase", null, { supplierId: party.id, supplierName: party.name, supplierPhone: party.phone, supplierAddress: party.address, supplierGstin: party.gstin });
      } else {
        openDocEditor("bill", null, { customerId: party.id, customerName: party.name, customerPhone: party.phone, customerAddress: party.address, customerGstin: party.gstin });
      }
    },
  });

  // Navigation state
  let activeTab = "dashboard"; // dashboard | sales | stock | reports | expenses
  let salesSub = "bills"; // bills | estimates | udhar
  let stockSub = "items"; // items | purchases | suppliers | reorder
  let expSub = "expenses"; // expenses | warranty
  let reportRange = "today"; // today | week | month | year | all | custom
  let reportFrom = todayStr();
  let reportTo = todayStr();

  // Filters
  let billSearch = "";
  let billFilter = "all";
  let billSort = "newest";
  let estSearch = "";
  let udharSearch = "";
  let itemSearch = "";
  let itemCategory = "All";
  let purSearch = "";
  let supSearch = "";
  let expSearch = "";
  let warSearch = "";

  // 30-minute idle unlock window (survives Android tab reloads/WhatsApp switches, clears on Lock/Sign Out)
  const UNLOCK_TS_KEY = "popy_unlock_ts_v1";
  const UNLOCK_TTL_MS = 30 * 60 * 1000;
  function readRecentUnlock() {
    try {
      const ts = Number(localStorage.getItem(UNLOCK_TS_KEY) || 0);
      return ts > 0 && Date.now() - ts < UNLOCK_TTL_MS;
    } catch (e) { return false; }
  }
  function touchUnlockTs() {
    try { localStorage.setItem(UNLOCK_TS_KEY, String(Date.now())); } catch (e) {}
  }
  function clearUnlockTs() {
    try { localStorage.removeItem(UNLOCK_TS_KEY); } catch (e) {}
  }
  let unlockedSession = readRecentUnlock();
  let offlineBypass = false;
  let deferredInstallPrompt = null;
  let gsPinPromptOpen = false;
  let lockoutTimer = null;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = (s) =>
    String(s === undefined || s === null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const fmtMoney = (n) =>
    "₹" +
    Number(n || 0).toLocaleString("en-IN", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  function todayStr() {
    return DB.localDateStr ? DB.localDateStr() : new Date().toISOString().slice(0, 10);
  }
  function drawRoundRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, rad); return; }
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }
  const genId = (prefix) => prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);

  function showToast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 3200);
  }

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function isStandalone() {
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  }
  function isIos() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent);
  }
  function updateInstallButton() {
    const btn = $("#installBtn");
    if (!btn) return;
    if (isStandalone()) btn.classList.add("hidden");
    else if (deferredInstallPrompt || isIos()) btn.classList.remove("hidden");
  }

  function nextNumber(collection, prefix, field) {
    const list = DB.getState()[collection] || [];
    let maxNum = 0;
    list.forEach((r) => {
      const m = String(r[field] || "").match(/(\d+)$/);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    });
    return prefix + "-" + String(maxNum + 1).padStart(3, "0");
  }

  function normalizePhoneKey(raw) {
    const d = String(raw || "").replace(/\D/g, "");
    return d.length >= 10 ? d.slice(-10) : "";
  }
  function normalizePhoneForWa(raw) {
    const d = String(raw || "").replace(/\D/g, "").replace(/^0+/, "");
    if (d.length < 10) return "";
    return d.length === 10 ? "91" + d : d;
  }

  function posNum(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function computeDocTotals(lines, discountType, discountValue, taxEnabled, gstRate, paidAmount, taxMode) {
    const subtotal = Math.round(lines.reduce((s, l) => s + posNum(l.qty) * posNum(l.price), 0) * 100) / 100;
    const dVal = posNum(discountValue);
    const discountAmount = Math.min(subtotal, Math.round((discountType === "percent" ? (subtotal * dVal) / 100 : dVal) * 100) / 100);
    const afterDisc = Math.max(0, subtotal - discountAmount);
    const split = DB.computeTaxSplit(afterDisc, posNum(gstRate), taxEnabled, taxMode || "exclusive");
    const tendered = posNum(paidAmount);
    const paid = Math.min(tendered, split.total);
    const changeDue = Math.max(0, Math.round((tendered - split.total) * 100) / 100);
    const balanceDue = Math.max(0, Math.round((split.total - paid) * 100) / 100);
    return {
      subtotal,
      discountAmount,
      taxable: split.taxable,
      gstRate: split.gstRate,
      taxMode: split.taxMode,
      cgst: split.cgst,
      sgst: split.sgst,
      total: split.total,
      paidAmount: Math.round(paid * 100) / 100,
      changeDue,
      balanceDue,
    };
  }

  function statusBadge(b) {
    if (b.status === "Cancelled") return '<span class="badge cancelled">Cancelled</span>';
    const due = Number(b.balanceDue || 0);
    const paid = Number(b.paidAmount || 0);
    if (due <= 0 && Number(b.total || 0) > 0) return '<span class="badge paid">Paid</span>';
    if (paid > 0 && due > 0) return '<span class="badge partial">Partial</span>';
    return '<span class="badge unpaid">Unpaid</span>';
  }

  // Header status: clickable diagnostics + shows real sync errors clearly!
  function updateHeaderStatus() {
    const status = DB.getStatus();
    const state = DB.getState();
    const bName = (state.settings && state.settings.businessName) || "POPY ELECTRICALS";
    $("#headerBrandName").textContent = bName;
    if ($("#sidebarBrandName")) $("#sidebarBrandName").textContent = bName;
    const pill = $("#statusPill");
    if (!status.online) {
      pill.className = "status-pill offline";
      pill.textContent = "● Offline (Saved)";
    } else if (status.syncing) {
      pill.className = "status-pill";
      pill.textContent = "↻ Syncing…";
    } else if (status.firebaseError || status.sheetsError) {
      pill.className = "status-pill offline";
      pill.textContent = status.sheetsError && status.sheetsError.includes("PIN")
        ? "⚠ Enter Sync PIN"
        : "⚠ Sync Issue (Tap)";
    } else if (status.firebaseConnected && status.sheetsConnected) {
      pill.className = "status-pill ok";
      pill.textContent = "● All Saved & Synced";
    } else if (status.firebaseConnected || status.sheetsConnected) {
      pill.className = "status-pill ok";
      pill.textContent = status.firebaseConnected ? "● Cloud Live" : "● Sheet Live";
    } else {
      pill.className = "status-pill";
      pill.textContent = "● Local Saved";
    }
  }

  function openSyncHealthModal() {
    const st = DB.getStatus();
    const pinIssue = /team_pin|invalid.*pin/i.test(String(st.sheetsError || ""));
    openModal(
      "Sync Health & Diagnostics",
      `
        <div class="card" style="background:var(--bg)">
          <div style="margin-bottom:6px"><b>Internet:</b> ${st.online ? "Online" : "Offline (Local-First Safe)"}</div>
          <div style="margin-bottom:6px"><b>Firebase:</b> ${st.firebaseConnected ? "Connected" : esc(st.firebaseError || "Not connected")}${st.userEmail ? " (" + esc(st.userEmail) + ")" : ""}</div>
          <div style="margin-bottom:6px"><b>Google Sheets:</b> ${st.sheetsConnected ? "Synced" : `<span style="${pinIssue ? "color:var(--accent);font-weight:700" : ""}">${esc(st.sheetsError || "Not synced yet")}</span>`}</div>
          ${pinIssue ? `<div class="muted" style="margin-bottom:6px">Auto-sync paused to avoid locking the sheet. Check <b>TEAM_PIN</b> in Apps Script → Project Settings → Script Properties and enter the exact same value using <b>Set TEAM_PIN</b>.</div>` : ""}
          <div class="muted">Last sync: ${st.lastSyncAt ? esc(new Date(st.lastSyncAt).toLocaleString("en-IN")) : "Never"}</div>
          <div class="muted" style="font-size:11.5px;margin-top:3px">⚡ Smart Delta Sync active · Offline cache: LocalStorage + IndexedDB</div>
          ${st.storageNote ? `<div class="muted" style="font-size:11.5px;margin-top:4px">ℹ️ ${esc(st.storageNote)}</div>` : ""}
        </div>
        <div class="row-2" style="margin-bottom:8px">
          <button id="shRetryBtn" class="btn ${pinIssue ? "btn-secondary" : "btn-primary"}" type="button">Sync Now (Fast)</button>
          <button id="shPinBtn" class="btn ${pinIssue ? "btn-primary" : "btn-secondary"}" type="button">Set TEAM_PIN</button>
        </div>
        <button id="shFullSyncBtn" class="btn btn-secondary btn-sm" style="width:100%" type="button">Full Sync (Download All Data)</button>
      `
    );
    $("#shRetryBtn").addEventListener("click", async () => {
      closeModal();
      const res = await DB.refreshAll();
      showToast(res && res.ok ? (res.throttled ? "Already up to date!" : "Synced!") : (res && res.error) || "Offline / needs login");
    });
    $("#shFullSyncBtn").addEventListener("click", async () => {
      closeModal();
      showToast("Running full sync…");
      const res = await DB.refreshAll({ force: true });
      showToast(res && res.ok ? "Full sync complete!" : (res && res.error) || "Offline / needs login");
    });
    $("#shPinBtn").addEventListener("click", () => {
      closeModal();
      maybePromptGsPin(true);
    });
  }

  function openPhotoZoom(url, title) {
    const safeUrl = /^https?:\/\//i.test(String(url || "")) ? url : "";
    if (!safeUrl) return showToast("Invalid photo link.");
    openModal(title || "Photo Preview", `<img src="${esc(safeUrl)}" alt="Photo" style="width:100%;border-radius:12px;max-height:70vh;object-fit:contain;background:#000" /><div style="margin-top:10px;text-align:center"><a class="btn btn-secondary btn-sm" href="${esc(safeUrl)}" target="_blank" rel="noopener">Open Full Image</a></div>`);
  }

  // Custom Payment Request Link Generator (UPI)
  function openCustomPaymentLinkModal() {
    const s = DB.getState().settings || {};
    if (!s.upiId) {
      showToast("Set your UPI ID in Settings first!");
    }
    openModal(
      "Custom Payment Request Link",
      `
        <div class="field"><label>UPI ID</label><input id="cpUpiId" class="input" placeholder="name@upi" value="${esc(s.upiId || "")}" /></div>
        <div class="row-2">
          <div class="field"><label>Amount (₹)</label><input id="cpAmount" class="input" type="number" step="any" placeholder="e.g. 1250" /></div>
          <div class="field"><label>Customer Phone (optional)</label><input id="cpPhone" class="input" type="tel" placeholder="10-digit mobile" /></div>
        </div>
        <div class="field"><label>Customer Name / Bill # / Note</label><input id="cpNote" class="input" placeholder="e.g. PE-012 Balance" /></div>
        <div class="field"><label>Generated UPI Link</label><textarea id="cpOutput" class="textarea" readonly style="min-height:60px;font-size:12px"></textarea></div>
        <div class="row-2">
          <button id="cpCopyBtn" class="btn btn-secondary" type="button">Copy Link</button>
          <button id="cpWaBtn" class="btn btn-ok" type="button">Send on WhatsApp</button>
        </div>
      `
    );
    const build = () => {
      const upi = $("#cpUpiId").value.trim();
      const amt = Number($("#cpAmount").value || 0);
      const note = $("#cpNote").value.trim() || "Payment";
      if (!upi || amt <= 0) {
        $("#cpOutput").value = "";
        return "";
      }
      const link = `upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(s.upiName || s.businessName || "POPY ELECTRICALS")}&am=${amt.toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;
      $("#cpOutput").value = link;
      return link;
    };
    ["#cpUpiId", "#cpAmount", "#cpNote"].forEach((sel) => $(sel).addEventListener("input", build));
    $("#cpCopyBtn").addEventListener("click", async () => {
      const link = build();
      if (!link) return showToast("Enter UPI ID and amount.");
      try { await navigator.clipboard.writeText(link); showToast("UPI link copied!"); }
      catch (e) { showToast("Copy failed — select and copy manually."); }
    });
    $("#cpWaBtn").addEventListener("click", () => {
      const link = build();
      if (!link) return showToast("Enter UPI ID and amount.");
      const amt = Number($("#cpAmount").value || 0);
      const note = $("#cpNote").value.trim();
      const ph = normalizePhoneForWa($("#cpPhone").value);
      const msg = encodeURIComponent(`*${s.businessName || "POPY ELECTRICALS"}*\nPayment Request: *${fmtMoney(amt)}*${note ? `\nRef: ${note}` : ""}\n\nPay via UPI:\n${link}\n\nPlease reply with the screenshot after payment. Thank you!`);
      window.open(ph ? `https://wa.me/${ph}?text=${msg}` : `https://wa.me/?text=${msg}`, "_blank", "noopener");
    });
  }

  // ---------- Modal ----------
  function openModal(title, bodyHtml, onClose) {
    openModal._confirmClose = null;
    $("#modalRoot").innerHTML = `
      <div class="modal-backdrop" id="modalBackdrop">
        <div class="modal-sheet" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h3>${esc(title)}</h3>
            <button class="icon-btn" id="modalCloseBtn" type="button" aria-label="Close">✕</button>
          </div>
          <div id="modalBody">${bodyHtml}</div>
        </div>
      </div>
    `;
    openModal._onClose = onClose || null;
    let downOnBackdrop = false;
    const guardedClose = () => {
      if (typeof openModal._confirmClose === "function") {
        const msg = openModal._confirmClose();
        if (msg && !confirm(msg)) return;
      }
      closeModal();
    };
    $("#modalCloseBtn").addEventListener("click", guardedClose);
    $("#modalBackdrop").addEventListener("mousedown", (e) => { downOnBackdrop = e.target.id === "modalBackdrop"; });
    $("#modalBackdrop").addEventListener("click", (e) => {
      if (downOnBackdrop && e.target.id === "modalBackdrop") guardedClose();
      downOnBackdrop = false;
    });
    document.body.style.overflow = "hidden";
    if (openModal._esc) document.removeEventListener("keydown", openModal._esc);
    openModal._esc = (e) => {
      if (e.key === "Escape" && $("#modalBackdrop")) guardedClose();
    };
    document.addEventListener("keydown", openModal._esc);
  }
  function closeModal() {
    $("#modalRoot").innerHTML = "";
    document.body.style.overflow = "";
    openModal._confirmClose = null;
    if (openModal._esc) {
      document.removeEventListener("keydown", openModal._esc);
      openModal._esc = null;
    }
    if (window._popyDocDdHandler) {
      document.removeEventListener("click", window._popyDocDdHandler);
      window._popyDocDdHandler = null;
    }
    if (openModal._onClose) {
      const fn = openModal._onClose;
      openModal._onClose = null;
      fn();
    }
  }

  // ---------- Gate: First-Time Firebase Login -> Every-Refresh Device PIN ----------
  function showGate() {
    const overlay = $("#gateOverlay");
    const status = DB.getStatus();
    const hasPin = Boolean(DB.getEffectivePinHash());
    const lock = DB.getLockoutInfo();
    const needsCloudLogin = !status.userEmail && !offlineBypass;

    overlay.classList.remove("hidden");
    clearInterval(lockoutTimer);

    if (!status.authReady) {
      overlay.innerHTML = `<div class="gate-card"><img src="logo.png" class="gate-logo" alt="Logo"/><h1 class="gate-title">POPY ELECTRICALS</h1><p class="gate-sub">Checking secure session…</p></div>`;
      return;
    }

    if (unlockedSession && !needsCloudLogin && hasPin && lock.remainingSeconds <= 0) {
      overlay.classList.add("hidden");
      render();
      DB.refreshAll({ silentIfNoPin: true });
      maybePromptGsPin();
      return;
    }

    if (needsCloudLogin) {
      overlay.innerHTML = `
        <div class="gate-card">
          <img src="logo.png" alt="POPY ELECTRICALS" class="gate-logo" />
          <h1 class="gate-title">POPY ELECTRICALS</h1>
          <p class="gate-sub">Step 1: Sign in with your authorized account</p>
          <div class="field">
            <label for="gateEmail">Authorized Email</label>
            <input id="gateEmail" class="input" type="email" autocomplete="username" placeholder="staff@email.com" />
          </div>
          <div class="field">
            <label for="gatePass">Password</label>
            <input id="gatePass" class="input" type="password" autocomplete="current-password" placeholder="Password" />
          </div>
          <div id="fbLoginErr" class="err-text"></div>
          <button id="gateFbLoginBtn" class="btn btn-primary" style="width:100%;margin-bottom:8px" type="button">Sign In to Cloud</button>
          <button id="gateForgotBtn" class="btn btn-secondary btn-sm" style="width:100%" type="button">Forgot / Reset Password?</button>
        </div>
      `;
      $("#gateFbLoginBtn").addEventListener("click", async () => {
        const email = $("#gateEmail").value.trim();
        const pass = $("#gatePass").value;
        const err = $("#fbLoginErr");
        err.textContent = "";
        try {
          $("#gateFbLoginBtn").disabled = true;
          $("#gateFbLoginBtn").textContent = "Signing in…";
          await DB.signInEmailPassword(email, pass);
          showToast("Signed in! Now unlock with your Device PIN.");
          showGate();
        } catch (e) {
          err.textContent = e && e.code === "auth/too-many-requests"
            ? "Too many wrong attempts. Temporarily blocked by Firebase."
            : (e && e.message) || "Sign-in failed.";
        } finally {
          if ($("#gateFbLoginBtn")) {
            $("#gateFbLoginBtn").disabled = false;
            $("#gateFbLoginBtn").textContent = "Sign In to Cloud";
          }
        }
      });
      $("#gateForgotBtn").addEventListener("click", async () => {
        const email = $("#gateEmail").value.trim();
        if (!email) return showToast("Type your email above first.");
        const res = await DB.sendPasswordReset(email);
        showToast(res.ok ? `Password reset email sent to ${email}!` : res.error);
      });
      return;
    }

    const isLocked = lock.remainingSeconds > 0;
    overlay.innerHTML = `
      <div class="gate-card">
        <img src="logo.png" alt="POPY ELECTRICALS" class="gate-logo" />
        <h1 class="gate-title">POPY ELECTRICALS</h1>
        <p class="gate-sub">${status.userEmail ? esc(status.userEmail) : "Offline Mode"} · Device Lock</p>
        ${
          hasPin
            ? `
              <div class="field">
                <label for="gatePinInput">Enter Device Lock PIN</label>
                <input id="gatePinInput" class="input pin-mask" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" inputmode="numeric" placeholder="Enter PIN" ${isLocked ? "disabled" : ""} />
              </div>
              <div id="gateErr" class="err-text">${isLocked ? `Locked for ${lock.remainingSeconds}s after wrong attempts.` : ""}</div>
              <button id="gateUnlockBtn" class="btn btn-primary" style="width:100%" type="button" ${isLocked ? "disabled" : ""}>Unlock Counter</button>
            `
            : `
              <div class="field">
                <label for="newPinInput">Set Device Lock PIN (asked on every refresh)</label>
                <input id="newPinInput" class="input pin-mask" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" inputmode="numeric" placeholder="Choose 4–8 digit PIN" />
              </div>
              <button id="setPinBtn" class="btn btn-primary" style="width:100%;margin-bottom:8px" type="button">Save PIN & Enter</button>
            `
        }
        <hr style="border:none;border-top:1px solid var(--border);margin:14px 0" />
        <button id="gateSwitchUserBtn" class="btn btn-secondary btn-sm" type="button">${status.userEmail ? "Sign Out / Switch Account" : "Back to Cloud Login"}</button>
      </div>
    `;

    if (isLocked) {
      lockoutTimer = setInterval(() => {
        const l = DB.getLockoutInfo();
        if (l.remainingSeconds <= 0) {
          clearInterval(lockoutTimer);
          showGate();
        } else if ($("#gateErr")) {
          $("#gateErr").textContent = `Locked for ${l.remainingSeconds}s after wrong attempts.`;
        }
      }, 1000);
    }

    const pinElFocus = $("#gatePinInput") || $("#gateEmail") || $("#newPinInput");
    if (pinElFocus && !isLocked) setTimeout(() => { try { pinElFocus.focus(); } catch (e) {} }, 40);

    const unlockBtn = $("#gateUnlockBtn");
    if (unlockBtn) {
      const doUnlock = async () => {
        const res = await DB.verifyDevicePin($("#gatePinInput").value);
        if (res.ok) {
          DB.clearLockout();
          unlockedSession = true;
          touchUnlockTs();
          overlay.classList.add("hidden");
          render();
          DB.refreshAll({ silentIfNoPin: true });
          maybePromptGsPin();
        } else {
          const fail = DB.recordFailedPinAttempt();
          if (fail.signOutRecommended) await DB.signOutUser();
          $("#gateErr").textContent = fail.locked
            ? `Locked for ${fail.lockoutSeconds}s.`
            : `Wrong PIN (${fail.remaining} tries left).`;
          if (fail.locked) showGate();
        }
      };
      unlockBtn.addEventListener("click", doUnlock);
      $("#gatePinInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") doUnlock();
      });
    }

    if ($("#setPinBtn")) {
      $("#setPinBtn").addEventListener("click", async () => {
        const val = $("#newPinInput").value.trim();
        if (val.length < 4) return showToast("Enter at least 4 digits/characters.");
        await DB.setLocalDevicePin(val);
        unlockedSession = true;
        overlay.classList.add("hidden");
        showToast("Device PIN saved! Asked on every refresh.");
        render();
        DB.refreshAll({ silentIfNoPin: true });
        maybePromptGsPin();
      });
    }

    $("#gateSwitchUserBtn").addEventListener("click", async () => {
      offlineBypass = false;
      if (status.userEmail) await DB.signOutUser();
      showGate();
    });
  }

  function maybePromptGsPin(force) {
    if (!DB.getSheetsUrl() || (!force && DB.getGsPin()) || gsPinPromptOpen) return;
    gsPinPromptOpen = true;
    openModal(
      "Google Sheets TEAM_PIN",
      `
        <p class="muted" style="margin-top:0">${DB.isAdminUser() ? "Save <b>TEAM_PIN</b> once to your private Firestore vault so every staff phone auto-loads it without typing!" : "Enter <b>TEAM_PIN</b> to sync with Google Sheets."}</p>
        <div class="field">
          <label for="gsPinPromptInput">TEAM_PIN</label>
          <input id="gsPinPromptInput" class="input pin-mask" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" placeholder="Enter TEAM_PIN" />
        </div>
        <div class="row-2">
          <button id="gsPinSkipBtn" class="btn btn-secondary" type="button">Later</button>
          <button id="gsPinSaveBtn" class="btn btn-primary" type="button">${DB.isAdminUser() ? "Save to Vault & Sync" : "Save & Sync"}</button>
        </div>
      `,
      () => { gsPinPromptOpen = false; }
    );
    $("#gsPinSkipBtn").addEventListener("click", closeModal);
    $("#gsPinSaveBtn").addEventListener("click", async () => {
      const pin = $("#gsPinPromptInput").value.trim();
      if (!pin) return showToast("Enter TEAM_PIN");
      const btn = $("#gsPinSaveBtn");
      btn.disabled = true;
      btn.textContent = "Verifying…";
      await DB.saveTeamPinToVault(pin);
      const res = await DB.syncWithSheets({ force: true });
      if (res && res.ok) {
        closeModal();
        showToast("Synced & TEAM_PIN saved for team!");
      } else {
        btn.disabled = false;
        btn.textContent = DB.isAdminUser() ? "Save to Vault & Sync" : "Save & Sync";
        showToast((res && res.error) || "Invalid TEAM_PIN — check Apps Script Properties.");
      }
    });
  }

  // ---------- Ledgers & Date Range Helpers ----------
  function getRangeBounds(range) {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const d = now.getDate();
    const iso = (dt) => (DB.localDateStr ? DB.localDateStr(dt) : dt.toISOString().slice(0, 10));
    if (range === "today") return [iso(now), iso(now)];
    if (range === "week") {
      const start = new Date(y, m, d - 6);
      return [iso(start), iso(now)];
    }
    if (range === "month") return [iso(new Date(y, m, 1)), iso(now)];
    if (range === "year") return [iso(new Date(y, 0, 1)), iso(now)];
    if (range === "custom") return [reportFrom || "0000-01-01", reportTo || "9999-12-31"];
    return ["0000-01-01", "9999-12-31"];
  }

  function groupLedger(records, nameField, phoneField) {
    const map = new Map();
    records.forEach((r) => {
      if (r.status === "Cancelled") return;
      const pk = normalizePhoneKey(r[phoneField]);
      const name = String(r[nameField] || "Walk-in").trim();
      const key = pk || name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { key, name, phone: r[phoneField] || "", total: 0, paid: 0, due: 0, lastDate: "", docs: [] });
      }
      const g = map.get(key);
      g.total += Number(r.total || 0);
      g.paid += Number(r.paidAmount || 0);
      g.due += Number(r.balanceDue || 0);
      if (String(r.date || "") > g.lastDate) g.lastDate = String(r.date || "");
      g.docs.push(r);
    });
    return Array.from(map.values())
      .filter((g) => g.due > 0)
      .sort((a, b) => b.due - a.due);
  }

  // ---------- Views ----------
  // Theme helper (default: crisp White & Light Red)
  function applyTheme(mode) {
    const theme = mode === "dark" ? "dark" : "light";
    if (theme === "dark") document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
    try { localStorage.setItem("popy_theme", theme); } catch (e) {}
    const btn = $("#themeToggleBtn");
    if (btn) btn.textContent = theme === "dark" ? "☀️" : "🌙";
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#0b0d11" : "#fbf6f6");
  }
  function getCurrentTheme() {
    try { return localStorage.getItem("popy_theme") === "dark" ? "dark" : "light"; } catch (e) { return "light"; }
  }

  function renderDashboard(state) {
    const today = todayStr();
    const todayFin = DB.computeFinancialSummary(state, today, today);
    const allFin = DB.computeFinancialSummary(state);
    const activeBills = state.bills.filter((b) => b.status !== "Cancelled");
    const todayBills = activeBills.filter((b) => String(b.date || "").slice(0, 10) === today);
    const totalReceivables = allFin.receivables;
    const supplierPayable = allFin.supplierPayable;
    const reorderList = DB.rankLowStockItems(state.items, state.bills, 30);

    return `
      <div class="quick-actions">
        <button class="btn btn-primary" id="qaNewBill" type="button">+ Bill</button>
        <button class="btn btn-navy" id="qaNewPurchase" type="button">+ Purchase</button>
        <button class="btn btn-secondary" id="qaNewEst" type="button">+ Estimate</button>
        <button class="btn btn-secondary" id="qaNewExp" type="button">+ Expense</button>
      </div>

      <div class="card home-all-sections">
        <div class="section-head" style="margin-bottom:8px">
          <h2 style="font-size:15px">All Sections</h2>
        </div>
        <div class="hub-grid">
          <button class="hub-tile" data-home-go="estimates" type="button"><span class="ico">📋</span><span>Estimates</span></button>
          <button class="hub-tile" data-home-go="bills" type="button"><span class="ico">🧾</span><span>Bills</span></button>
          <button class="hub-tile" data-home-go="items" type="button"><span class="ico">📦</span><span>Items</span></button>
          <button class="hub-tile" data-home-go="purchases" type="button"><span class="ico">🚚</span><span>Purchases</span></button>
          <button class="hub-tile" data-home-go="reports" type="button"><span class="ico">📈</span><span>Reports</span></button>
          <button class="hub-tile" data-home-go="udhar" type="button"><span class="ico">👥</span><span>Buyers</span></button>
          <button class="hub-tile" data-home-go="suppliers" type="button"><span class="ico">🏭</span><span>Suppliers</span></button>
          <button class="hub-tile" data-home-go="reorder" type="button"><span class="ico">⚠️</span><span>Low Stock</span></button>
          <button class="hub-tile" data-home-go="warranty" type="button"><span class="ico">🛡️</span><span>Warranty</span></button>
          <button class="hub-tile" data-home-go="expenses" type="button"><span class="ico">💸</span><span>Expenses</span></button>
          <button class="hub-tile" data-home-go="paylink" type="button"><span class="ico">🔗</span><span>Pay Link</span></button>
          <button class="hub-tile" data-home-go="settings" type="button"><span class="ico">⚙️</span><span>Settings</span></button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card income clickable" id="kpiIncome">
          <div class="kpi-label">Today's Income (Collected)</div>
          <div class="kpi-value">${fmtMoney(todayFin.salesCollected)}</div>
          <div class="muted">Today Billed: ${fmtMoney(todayFin.salesBilled)} · ${todayBills.length} bill(s)</div>
        </div>
        <div class="kpi-card due clickable" id="kpiDue">
          <div class="kpi-label">Total Pending (All-Time)</div>
          <div class="kpi-value">${fmtMoney(totalReceivables)}</div>
          <div class="muted">${activeBills.length} total bills · ${state.estimates.length} est.</div>
        </div>
      </div>

      <div class="card">
        <div class="section-head" style="margin-bottom:8px">
          <h2 style="font-size:15px">Today's Payment Split</h2>
          <button class="btn btn-secondary btn-sm" id="goReportsBtn" type="button">Reports</button>
        </div>
        <div class="summary-row">
          <div class="mini-stat"><div class="lbl">Cash (Today)</div><div class="val" style="color:var(--ok)">${fmtMoney(todayFin.cashCollected)}</div></div>
          <div class="mini-stat"><div class="lbl">UPI (Today)</div><div class="val" style="color:var(--accent)">${fmtMoney(todayFin.upiCollected)}</div></div>
          <div class="mini-stat"><div class="lbl">Pending (All)</div><div class="val" style="color:var(--warn)">${fmtMoney(totalReceivables)}</div></div>
        </div>
      </div>

      ${
        (DB.getState().settings || {}).enableGallaClose
          ? (() => {
              const cashExp = state.expenses.filter((e) => String(e.date || "").slice(0, 10) === today && e.paymentMethod === "Cash").reduce((s, e) => s + Number(e.amount || 0), 0);
              const cashPur = state.purchases.filter((p) => p.status !== "Cancelled" && String(p.date || "").slice(0, 10) === today).reduce((s, p) => s + Number(p.cashPaid || 0), 0);
              const expected = Math.round((todayFin.cashCollected - cashExp - cashPur) * 100) / 100;
              return `<div class="card">
                <div class="section-head" style="margin-bottom:6px"><h2 style="font-size:15px">💵 Today's Cash / Galla Close</h2></div>
                <div class="summary-row">
                  <div class="mini-stat"><div class="lbl">Cash In</div><div class="val" style="color:var(--ok)">${fmtMoney(todayFin.cashCollected)}</div></div>
                  <div class="mini-stat"><div class="lbl">Cash Out</div><div class="val" style="color:var(--warn)">${fmtMoney(cashExp + cashPur)}</div></div>
                  <div class="mini-stat"><div class="lbl">Expected Drawer</div><div class="val">${fmtMoney(expected)}</div></div>
                </div>
              </div>`;
            })()
          : ""
      }

      ${
        reorderList.length
          ? `<div class="card">
               <div class="section-head" style="margin-bottom:8px">
                 <h2 style="font-size:15px">⚠ Low Stock / High Sales (${reorderList.length})</h2>
                 <button class="btn btn-secondary btn-sm" id="goReorderBtn" type="button">Reorder List</button>
               </div>
               <div style="display:flex;flex-wrap:wrap;gap:6px">
                 ${reorderList.slice(0, 6).map((it) => `<button class="badge ${it.priority === "Urgent" ? "urgent" : "low"}" data-go-reorder-badge="1" type="button" style="cursor:pointer;border:none">${esc(it.name)}: ${it.stock} left · ${it.sold30} sold</button>`).join("")}
               </div>
             </div>`
          : ""
      }

      <div class="card">
        <div class="section-head" style="margin-bottom:8px">
          <h2 style="font-size:15px">Recent Bills</h2>
          <button class="btn btn-secondary btn-sm" id="goBillsBtn" type="button">All Sales</button>
        </div>
        ${
          activeBills.length
            ? activeBills.slice(0, 4).map((b) => `
              <div class="clickable" data-edit-bill="${esc(b.id)}" style="display:flex;justify-content:space-between;align-items:center;padding:8px 4px;border-bottom:1px solid var(--border);cursor:pointer;border-radius:6px">
                <div>
                  <div style="font-weight:700">${esc(b.billNo)} · ${esc(b.customerName || "Walk-in")}</div>
                  <div class="muted">${esc(b.date || "")} · ${statusBadge(b)}</div>
                </div>
                <div style="text-align:right;font-weight:800">${fmtMoney(b.total)}</div>
              </div>`).join("")
            : `<div class="muted">No bills yet. Tap <b>+ Bill</b> to start.</div>`
        }
      </div>
    `;
  }

  function renderBillsListHtml(state) {
    const phoneCounts = {};
    state.bills.forEach((b) => {
      const pk = normalizePhoneKey(b.customerPhone);
      if (pk && b.status !== "Cancelled") phoneCounts[pk] = (phoneCounts[pk] || 0) + 1;
    });
    const q = billSearch.trim().toLowerCase();
    let list = state.bills.filter((b) => {
      if (billFilter === "unpaid" && (b.status === "Cancelled" || b.balanceDue <= 0 || b.paidAmount > 0)) return false;
      if (billFilter === "partial" && (b.status === "Cancelled" || !(b.paidAmount > 0 && b.balanceDue > 0))) return false;
      if (billFilter === "paid" && (b.status === "Cancelled" || b.balanceDue > 0)) return false;
      if (billFilter === "cash" && !(b.paymentMethod === "Cash" || Number(b.cashPaid || 0) > 0)) return false;
      if (billFilter === "upi" && !(b.paymentMethod === "UPI" || Number(b.upiPaid || 0) > 0)) return false;
      if (billFilter === "cancelled" && b.status !== "Cancelled") return false;
      if (!q) return true;
      return String(b.billNo || "").toLowerCase().includes(q) || String(b.customerName || "").toLowerCase().includes(q) || String(b.customerPhone || "").toLowerCase().includes(q);
    });
    if (billSort === "highest") list.sort((a, b) => Number(b.total || 0) - Number(a.total || 0));
    else if (billSort === "due") list.sort((a, b) => Number(b.balanceDue || 0) - Number(a.balanceDue || 0));
    else if (billSort === "oldest") list.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    else list.sort((a, b) => DB.parseTs(b.updatedAt || b.date) - DB.parseTs(a.updatedAt || a.date));

    if (!list.length) return `<div class="empty-state">No bills match your filter.</div>`;
    return list.map((b) => {
      const pk = normalizePhoneKey(b.customerPhone);
      const isDup = pk && phoneCounts[pk] > 1 && b.status !== "Cancelled";
      return `
        <div class="rec-card ${b.status === "Cancelled" ? "cancelled" : ""}">
          <div class="rec-top">
            <div class="rec-left">
              ${b.photoUrl ? `<img src="${esc(b.photoUrl)}" class="rec-thumb" data-zoom="${esc(b.photoUrl)}" data-ztitle="${esc(b.billNo)}" alt="Bill" />` : ""}
              <div>
                <div class="rec-title">${esc(b.billNo)} · ${esc(b.customerName || "Walk-in")}</div>
                <div class="rec-meta">${esc(b.date || "")} ${b.customerPhone ? "· " + esc(b.customerPhone) : ""}</div>
                <div>${statusBadge(b)}<span class="badge info">${esc(b.paymentMethod || "Unpaid")}</span>${isDup ? `<span class="badge dup">Repeat (${phoneCounts[pk]})</span>` : ""}</div>
              </div>
            </div>
            <div class="rec-amount">
              <div class="total">${fmtMoney(b.total)}</div>
              ${b.balanceDue > 0 && b.status !== "Cancelled" ? `<div class="due">Due: ${fmtMoney(b.balanceDue)}</div>` : ""}
            </div>
          </div>
          <div class="muted">${esc(b.itemsSummary || DB.buildItemsSummary(b.items))}</div>
          <div class="rec-actions">
            ${b.customerPhone ? `<a class="btn btn-secondary btn-sm" href="tel:${esc(b.customerPhone)}">Call</a>` : ""}
            <button class="btn btn-ok btn-sm" data-wa-bill="${esc(b.id)}" type="button">WhatsApp</button>
            <button class="btn btn-secondary btn-sm" data-receipt-bill="${esc(b.id)}" type="button">Receipt PNG</button>
            <button class="btn btn-secondary btn-sm" data-print-bill="${esc(b.id)}" type="button">A4 Print</button>
            <button class="btn btn-secondary btn-sm" data-edit-bill="${esc(b.id)}" type="button">Edit</button>
          <button class="btn btn-secondary btn-sm" data-dup-bill="${esc(b.id)}" type="button">Duplicate</button>
            ${b.status !== "Cancelled" ? `<button class="btn btn-secondary btn-sm" data-cancel-bill="${esc(b.id)}" type="button">Cancel</button>` : ""}
            <button class="btn btn-danger btn-sm" data-delete-bill="${esc(b.id)}" type="button">Delete</button>
          </div>
        </div>`;
    }).join("");
  }

  function renderSalesTab(state) {
    const subNav = `
      <div class="subtabs">
        <button class="subtab-btn ${salesSub === "bills" ? "active" : ""}" data-sales-sub="bills" type="button">Bills (${state.bills.length})</button>
        <button class="subtab-btn ${salesSub === "estimates" ? "active" : ""}" data-sales-sub="estimates" type="button">Estimates (${state.estimates.length})</button>
        <button class="subtab-btn ${salesSub === "udhar" ? "active" : ""}" data-sales-sub="udhar" type="button">Pending / Credit</button>
        <button class="subtab-btn ${salesSub === "warranty" ? "active" : ""}" data-sales-sub="warranty" type="button">Warranty</button>
      </div>`;

    if (salesSub === "warranty") {
      return `${subNav}
        <div class="section-head">
          <h2>Warranty Lookup</h2>
          <button class="btn btn-primary btn-sm" id="addItemWarBtn" type="button">+ Add Item Warranty</button>
        </div>
        <div class="search-bar"><input id="warSearchInput" class="input" placeholder="Search phone, bill #, or item…" value="${esc(warSearch)}" /></div>
        <div id="warListWrap">${renderWarrantyListHtml(state)}</div>`;
    }

    if (salesSub === "estimates") {
      const ests = state.estimates || [];
      const pendingEst = ests.filter((e) => !e.convertedBillId);
      const convertedCount = ests.length - pendingEst.length;
      const pendingVal = pendingEst.reduce((s, e) => s + Number(e.total || 0), 0);
      return `${subNav}
        <div class="section-head"><h2>Estimates</h2><button class="btn btn-primary btn-sm" id="newEstBtn" type="button">+ New Estimate</button></div>
        <div class="summary-row" style="margin-bottom:10px">
          <div class="mini-stat"><div class="lbl">Total Quotes</div><div class="val">${ests.length}</div></div>
          <div class="mini-stat"><div class="lbl">Pending Value</div><div class="val" style="color:var(--accent)">${fmtMoney(pendingVal)}</div></div>
          <div class="mini-stat"><div class="lbl">Converted</div><div class="val" style="color:#16a34a">${convertedCount}</div></div>
        </div>
        <div class="search-bar"><input id="estSearchInput" class="input" placeholder="Search estimate #, name, phone…" value="${esc(estSearch)}" /></div>
        <div id="estListWrap">${renderEstListHtml(state)}</div>`;
    }

    if (salesSub === "udhar") {
      const custs = state.customers || [];
      const rows = custs.map((c) => ({ party: c, ledger: DB.computePartyLedger(c, "customer", state) }));
      const totalDue = rows.reduce((s, r) => s + Math.max(0, r.ledger.balanceDue), 0);
      return `${subNav}
        <div class="section-head">
          <h2>Buyers / Customers (${custs.length})</h2>
          <button class="btn btn-primary btn-sm" id="addCustomerBtn" type="button">+ Add Buyer</button>
        </div>
        <div class="summary-row" style="margin-bottom:9px">
          <div class="mini-stat"><div class="lbl">Buyers</div><div class="val">${custs.length}</div></div>
          <div class="mini-stat"><div class="lbl">Total Due</div><div class="val" style="color:var(--warn)">${fmtMoney(totalDue)}</div></div>
          <div class="mini-stat"><div class="lbl">With Balance</div><div class="val">${rows.filter((r) => r.ledger.balanceDue > 0).length}</div></div>
        </div>
        <div class="chips">
          <button class="chip ${buyerFilter === "all" ? "active" : ""}" data-buyer-filter="all" type="button">All Buyers</button>
          <button class="chip ${buyerFilter === "due" ? "active" : ""}" data-buyer-filter="due" type="button">Due Only</button>
        </div>
        <div class="search-bar"><input id="udharSearchInput" class="input" placeholder="Search buyer name, phone, GSTIN…" value="${esc(udharSearch)}" /></div>
        <div id="udharListWrap">${renderPartyDirectoryHtml("customer", state, udharSearch)}</div>`;
    }

    const pendingBills = state.bills.filter((b) => b.status !== "Cancelled" && Number(b.balanceDue || 0) > 0);
    return `${subNav}
      <div class="section-head"><h2>Bills</h2><div style="display:flex;gap:6px"><button class="btn btn-secondary btn-sm" id="customPayLinkBtn" type="button">UPI Link</button><button class="btn btn-primary btn-sm" id="newBillBtn" type="button">+ New Bill</button></div></div>
      <div class="search-bar">
        <input id="billSearchInput" class="input" placeholder="Search bill #, name, phone…" value="${esc(billSearch)}" />
        <select id="billSortSelect" class="select" style="width:110px;flex-shrink:0">
          <option value="newest" ${billSort === "newest" ? "selected" : ""}>Newest</option>
          <option value="due" ${billSort === "due" ? "selected" : ""}>Due High</option>
          <option value="highest" ${billSort === "highest" ? "selected" : ""}>Amt High</option>
          <option value="oldest" ${billSort === "oldest" ? "selected" : ""}>Oldest</option>
        </select>
      </div>
      <div class="chips">
        ${[["all", "All"], ["unpaid", "Unpaid"], ["partial", "Partial Paid"], ["paid", "Paid"], ["cash", "Cash"], ["upi", "UPI"], ["cancelled", "Cancelled"]]
          .map(([k, l]) => `<button class="chip ${billFilter === k ? "active" : ""}" data-bill-filter="${k}" type="button">${l}</button>`).join("")}
      </div>
      <div id="billListWrap">${renderBillsListHtml(state)}</div>
      ${
        pendingBills.length
          ? `<div class="card" style="margin-top:14px;border-color:rgba(245,158,11,0.45)">
               <div class="section-head" style="margin-bottom:6px">
                 <h2 style="font-size:15px">Pending / Partial Paid (${pendingBills.length})</h2>
                 <button class="btn btn-secondary btn-sm" id="viewAllCreditBtn" type="button">Open Credit Ledger</button>
               </div>
               ${pendingBills.slice(0, 6).map((b) => `
                 <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid var(--border)">
                   <div><div style="font-weight:700">${esc(b.billNo)} · ${esc(b.customerName || "Walk-in")}</div><div class="muted">Paid ${fmtMoney(b.paidAmount)} of ${fmtMoney(b.total)}</div></div>
                   <div style="text-align:right"><div style="font-weight:800;color:var(--warn)">${fmtMoney(b.balanceDue)}</div><button class="btn btn-secondary btn-sm" data-edit-bill="${esc(b.id)}" type="button" style="min-height:28px;margin-top:2px">Add Pay</button></div>
                 </div>`).join("")}
             </div>`
          : ""
      }`;
  }

  function renderWarrantyListHtml(state) {
    const q = warSearch.trim().toLowerCase();
    const entries = [];
    state.bills.forEach((b) => {
      if (b.status === "Cancelled") return;
      (b.items || []).forEach((l) => {
        if (!l.warranty) return;
        const until = l.warrantyUntil || DB.computeWarrantyUntil(b.date, l.warranty);
        const match = !q || String(b.customerPhone || "").toLowerCase().includes(q) || String(b.customerName || "").toLowerCase().includes(q) || String(b.billNo || "").toLowerCase().includes(q) || String(l.name || "").toLowerCase().includes(q);
        if (match) entries.push({ billNo: b.billNo, date: b.date, customerName: b.customerName, customerPhone: b.customerPhone, item: l.name, warranty: l.warranty, until });
      });
    });
    const today = todayStr();
    const catWarItems = DB.sortSearchAlpha(
      state.items.filter((i) => i.warranty && (!q || String(i.name || "").toLowerCase().includes(q))),
      q,
      (i) => i.name
    );
    const billedHtml = entries.length
      ? entries.map((w) => {
          const active = w.until && w.until >= today;
          return `<div class="rec-card"><div class="rec-top"><div><div class="rec-title">${esc(w.item)}</div><div class="rec-meta">${esc(w.billNo)} · ${esc(w.customerName || "Walk-in")} ${w.customerPhone ? "· " + esc(w.customerPhone) : ""}</div><div class="muted">Bought: ${esc(w.date)} · Warranty: ${esc(w.warranty)}</div></div><div class="rec-amount"><span class="badge ${active ? "paid" : "unpaid"}">${active ? "Active" : "Expired"}</span><div class="muted">Till ${esc(w.until || "—")}</div></div></div></div>`;
        }).join("")
      : `<div class="empty-state">No billed warranty items found yet.</div>`;

    const catalogHtml = `
      <div class="card" style="margin-top:14px">
        <h3 style="margin:0 0 8px;font-size:15px">Catalog Items With Warranty (${catWarItems.length})</h3>
        ${catWarItems.length
          ? catWarItems.map((it) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid var(--border)">
                <div><div style="font-weight:700">${esc(it.name)}</div><div class="muted">Price: ${fmtMoney(it.price)}</div></div>
                <span class="badge info">${esc(it.warranty)}</span>
              </div>`).join("")
          : `<div class="muted">Tap <b>+ Add Item Warranty</b> above to assign warranty to any item in your list!</div>`}
      </div>`;
    return billedHtml + catalogHtml;
  }

  function openAddItemWarrantyModal() {
    let selectedItem = null;
    openModal(
      "Add / Update Item Warranty",
      `
        <div class="picker-wrap">
          <label style="font-size:12px;font-weight:600;color:var(--muted);display:block;margin-bottom:4px">Search Item from List</label>
          <input id="warItemSearch" class="input" placeholder="Type item name (matches 2nd word too)…" autocomplete="off" />
          <div id="warItemDd" class="picker-dropdown hidden"></div>
        </div>
        <div id="warPickedBadge" class="muted" style="margin-bottom:10px">No item selected yet.</div>
        <div class="chips">
          ${["", "3m", "6m", "1y", "2y", "3y", "5y"].map((c) => `<button class="chip" data-war-preset="${c}" type="button">${c || "None"}</button>`).join("")}
        </div>
        <div class="field"><label>Warranty Duration (e.g. 6m, 1y, 2y)</label><input id="warValInput" class="input" placeholder="e.g. 1y" /></div>
        <button id="saveWarBtn" class="btn btn-primary" style="width:100%" type="button">Save Warranty to Item</button>
      `
    );
    const inp = $("#warItemSearch");
    const dd = $("#warItemDd");
    const showDd = (q) => {
      const needle = String(q || "").trim().toLowerCase();
      const matches = DB.sortSearchAlpha(
        DB.getState().items.filter((i) => !needle || String(i.name || "").toLowerCase().includes(needle)),
        needle,
        (i) => i.name
      );
      dd.innerHTML = matches.slice(0, 14).map((it) => `
        <button class="picker-option" data-pick-war="${esc(it.id)}" type="button">
          <div><div class="picker-opt-name">${esc(it.name)}</div><div class="picker-opt-sub">${it.warranty ? "Current: " + esc(it.warranty) : "No warranty set"}</div></div>
          <div class="picker-opt-price">${fmtMoney(it.price)}</div>
        </button>`).join("") || `<div class="picker-option"><span class="muted">No matching items.</span></div>`;
      dd.classList.remove("hidden");
      dd.querySelectorAll("[data-pick-war]").forEach((opt) => opt.addEventListener("click", () => {
        selectedItem = DB.getState().items.find((x) => x.id === opt.dataset.pickWar);
        if (!selectedItem) return;
        inp.value = selectedItem.name;
        $("#warValInput").value = selectedItem.warranty || "";
        $("#warPickedBadge").innerHTML = `<span class="badge info">Selected: ${esc(selectedItem.name)}</span>`;
        dd.classList.add("hidden");
      }));
    };
    inp.addEventListener("focus", () => showDd(inp.value));
    inp.addEventListener("input", () => showDd(inp.value));
    document.querySelectorAll("[data-war-preset]").forEach((b) => b.addEventListener("click", () => {
      $("#warValInput").value = b.dataset.warPreset;
    }));
    $("#saveWarBtn").addEventListener("click", () => {
      if (!selectedItem) return showToast("Pick an item first.");
      const w = $("#warValInput").value.trim();
      DB.upsertRecord("items", { ...selectedItem, warranty: w }, `Set warranty "${w || "None"}" on ${selectedItem.name}`);
      closeModal();
      render();
      showToast(`Warranty synced to ${selectedItem.name}!`);
    });
  }

  function renderEstListHtml(state) {
    const q = estSearch.trim().toLowerCase();
    const list = state.estimates.filter((e) => !q || String(e.estimateNo || "").toLowerCase().includes(q) || String(e.customerName || "").toLowerCase().includes(q) || String(e.customerPhone || "").toLowerCase().includes(q));
    if (!list.length) return `<div class="empty-state">No estimates yet.</div>`;
    return list.map((e) => `
      <div class="rec-card">
        <div class="rec-top">
          <div>
            <div class="rec-title">${esc(e.estimateNo)} · ${esc(e.customerName || "Customer")}</div>
            <div class="rec-meta">${esc(e.date || "")} ${e.customerPhone ? "· " + esc(e.customerPhone) : ""}</div>
            ${e.convertedBillId ? `<span class="badge paid">Converted</span>` : `<span class="badge info">Estimate</span>`}${e.hidePrices ? `<span class="badge dup">Prices Hidden</span>` : ""}
          </div>
          <div class="rec-amount"><div class="total">${fmtMoney(e.total)}</div></div>
        </div>
        <div class="muted">${esc(e.itemsSummary || DB.buildItemsSummary(e.items))}</div>
        <div class="rec-actions">
          ${!e.convertedBillId ? `<button class="btn btn-primary btn-sm" data-convert-est="${esc(e.id)}" type="button">Convert → Bill</button>` : ""}
          <button class="btn btn-ok btn-sm" data-wa-est="${esc(e.id)}" type="button">WhatsApp</button>
          <button class="btn btn-secondary btn-sm" data-receipt-est="${esc(e.id)}" type="button">Receipt PNG</button>
          <button class="btn btn-secondary btn-sm" data-print-est="${esc(e.id)}" type="button">A4 Print</button>
          <button class="btn btn-secondary btn-sm" data-edit-est="${esc(e.id)}" type="button">Edit</button>
          <button class="btn btn-secondary btn-sm" data-dup-est="${esc(e.id)}" type="button">Duplicate</button>
          <button class="btn btn-danger btn-sm" data-delete-est="${esc(e.id)}" type="button">Delete</button>
        </div>
      </div>`).join("");
  }

  function renderPartyDirectoryHtml(partyType, state, searchStr) {
    const isSup = partyType === "supplier";
    const list = (isSup ? state.suppliers : state.customers) || [];
    const q = String(searchStr || "").trim().toLowerCase();
    const enriched = DB.sortSearchAlpha(
      list
        .map((p) => ({ party: p, ledger: DB.computePartyLedger(p, partyType, state) }))
        .filter(({ party, ledger }) => {
          if (!isSup && buyerFilter === "due" && ledger.balanceDue <= 0) return false;
          if (isSup && supFilter === "due" && ledger.balanceDue <= 0) return false;
          if (!q) return true;
          return String(party.name || "").toLowerCase().includes(q) || String(party.phone || "").toLowerCase().includes(q) || String(party.gstin || "").toLowerCase().includes(q);
        }),
      q,
      (x) => x.party.name
    );

    if (!enriched.length) {
      return `<div class="empty-state">No ${isSup ? "suppliers" : "buyers"} yet. Tap <b>+ Add ${isSup ? "Supplier" : "Buyer"}</b> to create their full profile & ledger!</div>`;
    }
    return enriched.map(({ party, ledger }) => `
      <div class="rec-card">
        <div class="rec-top">
          <div class="rec-left">
            ${party.photoUrl ? `<img src="${esc(party.photoUrl)}" class="rec-thumb" data-zoom="${esc(party.photoUrl)}" data-ztitle="${esc(party.name)}" alt="Photo"/>` : ""}
            <div>
              <div class="rec-title">${esc(party.name)}</div>
              <div class="rec-meta">${party.phone ? esc(party.phone) + " · " : ""}${esc(isSup ? party.category || "Wholesale" : party.type || "Retail")}${party.gstin ? " · GST: " + esc(party.gstin) : ""}</div>
              <div class="muted">${isSup ? "Bought" : "Billed"}: ${fmtMoney(ledger.totalBilled)} · Paid: ${fmtMoney(ledger.totalPaid)}${party.note ? " · " + esc(party.note.slice(0, 32)) : ""}</div>
            </div>
          </div>
          <div class="rec-amount">
            <div class="total" style="color:${ledger.balanceDue > 0 ? "var(--warn)" : "var(--ok)"}">${fmtMoney(ledger.balanceDue)}</div>
            <div class="muted">${ledger.balanceDue > 0 ? (isSup ? "To Pay" : "Due") : "Settled"}</div>
          </div>
        </div>
        <div class="rec-actions">
          <button class="btn btn-primary btn-sm" data-open-ledger="${esc(party.id)}" data-lkind="${partyType}" type="button">View Ledger</button>
          <button class="btn btn-ok btn-sm" data-add-pay="${esc(party.id)}" data-lkind="${partyType}" type="button">+ Payment</button>
          <button class="btn btn-navy btn-sm" data-doc-party="${esc(party.id)}" data-lkind="${partyType}" type="button">+ ${isSup ? "Purchase" : "Bill"}</button>
          <button class="btn btn-secondary btn-sm" data-edit-party="${esc(party.id)}" data-lkind="${partyType}" type="button">Edit</button>
          ${party.phone ? `<a class="btn btn-secondary btn-sm" href="tel:${esc(party.phone)}">Call</a>` : ""}
        </div>
      </div>`).join("");
  }

  function renderLedgerListHtml(ledger, searchStr, kind) {
    const q = String(searchStr || "").trim().toLowerCase();
    const list = ledger.filter((g) => !q || g.name.toLowerCase().includes(q) || String(g.phone || "").toLowerCase().includes(q));
    if (!list.length) return `<div class="empty-state">No pending ${kind === "customer" ? "customer Udhar" : "supplier payables"}!</div>`;
    return list.map((g) => `
      <div class="rec-card">
        <div class="rec-top">
          <div>
            <div class="rec-title">${esc(g.name)}</div>
            <div class="rec-meta">${g.phone ? esc(g.phone) + " · " : ""}${g.docs.length} unpaid bill(s) · Last: ${esc(g.lastDate)}</div>
          </div>
          <div class="rec-amount">
            <div class="total" style="color:var(--warn)">${fmtMoney(g.due)}</div>
            <div class="muted">of ${fmtMoney(g.total)}</div>
          </div>
        </div>
        <div class="rec-actions">
          ${g.phone ? `<a class="btn btn-secondary btn-sm" href="tel:${esc(g.phone)}">Call</a>` : ""}
          <button class="btn btn-ok btn-sm" data-ledger-wa="${esc(g.key)}" data-lkind="${kind}" type="button">WhatsApp Remind</button>
          <button class="btn btn-primary btn-sm" data-ledger-pay="${esc(g.key)}" data-lkind="${kind}" type="button">Record Payment</button>
        </div>
      </div>`).join("");
  }

  function renderItemsListHtml(state) {
    const q = itemSearch.trim().toLowerCase();
    const list = DB.sortSearchAlpha(
      state.items.filter((i) => {
        if (itemCategory !== "All" && (i.category || "General") !== itemCategory) return false;
        if (!q) return true;
        return String(i.name || "").toLowerCase().includes(q) || String(i.hsn || "").toLowerCase().includes(q) || String(i.sku || "").toLowerCase().includes(q) || String(i.category || "").toLowerCase().includes(q);
      }),
      q,
      (i) => i.name
    );
    if (!list.length) return `<div class="empty-state">No items found. Tap <b>+ Add Item</b>, <b>Sync Sheet</b>, or <b>Load Starters</b>.</div>`;
    // Precompute total sold qty per item across all non-cancelled bills
    const soldMap = new Map();
    (state.bills || []).forEach((b) => {
      if (!b || b.status === "Cancelled") return;
      (b.items || []).forEach((l) => {
        if (!l || !l.itemId) return;
        soldMap.set(l.itemId, Math.round(((soldMap.get(l.itemId) || 0) + Number(l.qty || 0)) * 1000) / 1000);
      });
    });
    const visible = list.slice(0, itemPageLimit);
    const moreCount = list.length - visible.length;
    const showMrpItems = Boolean((DB.getState().settings || {}).showMrpOnItems);
    return visible.map((it) => {
      const isLow = Number(it.stock || 0) < 0 || (Number(it.lowStock || 0) > 0 && Number(it.stock || 0) <= Number(it.lowStock || 0));
      const soldQty = soldMap.get(it.id) || 0;
      return `
        <div class="rec-card item-card-compact">
          <div class="rec-top">
            <div class="rec-left">
              ${it.photoUrl ? `<img src="${esc(it.photoUrl)}" class="rec-thumb" data-zoom="${esc(it.photoUrl)}" data-ztitle="${esc(it.name)}" alt="Item" />` : ""}
              <div style="min-width:0">
                <div class="rec-title">${esc(it.name)}</div>
                <div class="rec-meta">${(it.hsn || it.sku) ? "HSN: " + esc(it.hsn || it.sku) + " · " : ""}${esc(it.category || "General")} · ${esc(it.unit || "pcs")}</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:3px">
                  <span class="badge ${isLow ? "low" : "paid"}">Stock: ${it.stock}${it.subUnit && Number(it.packSize || 0) > 0 ? ` (${Math.round(Number(it.stock || 0) * Number(it.packSize) * 100) / 100} ${esc(it.subUnit)})` : ""}</span>
                  <span class="badge info">Sold: ${soldQty}</span>
                  ${it.warranty ? `<span class="badge info">War: ${esc(it.warranty)}</span>` : ""}
                </div>
              </div>
            </div>
            <div class="item-top-right">
              <div class="item-top-actions">
                <button class="btn btn-secondary btn-sm" data-edit-item="${esc(it.id)}" type="button">Edit</button>
                <button class="btn btn-danger btn-sm" data-delete-item="${esc(it.id)}" type="button">Delete</button>
              </div>
              <div class="rec-amount">
                <div class="total item-price-red">${fmtMoney(it.price)}</div>
                ${showMrpItems ? `<div class="muted" style="text-decoration:line-through">MRP ${fmtMoney(it.mrp)}</div>` : ""}
              </div>
            </div>
          </div>
        </div>`;
    }).join("") + (moreCount > 0 ? `<button id="itemsShowMoreBtn" class="btn btn-secondary" style="width:100%;margin-top:6px" type="button">Show More (${moreCount} more items)</button>` : "");
  }

  function renderStockTab(state) {
    const reorderList = DB.rankLowStockItems(state.items, state.bills, 30);
    const subNav = `
      <div class="subtabs">
        <button class="subtab-btn ${stockSub === "items" ? "active" : ""}" data-stock-sub="items" type="button">Items (${state.items.length})</button>
        <button class="subtab-btn ${stockSub === "purchases" ? "active" : ""}" data-stock-sub="purchases" type="button">Purchases (${state.purchases.length})</button>
        <button class="subtab-btn ${stockSub === "suppliers" ? "active" : ""}" data-stock-sub="suppliers" type="button">Suppliers</button>
        <button class="subtab-btn ${stockSub === "reorder" ? "active" : ""}" data-stock-sub="reorder" type="button">Low Stock (${reorderList.length})</button>
      </div>`;

    if (stockSub === "purchases") {
      const fin = DB.computeFinancialSummary(state);
      return `${subNav}
        <div class="section-head"><h2>Purchase Bills (Stock-IN)</h2><button class="btn btn-primary btn-sm" id="newPurchaseBtn" type="button">+ Purchase Bill</button></div>
        <div class="summary-row" style="margin-bottom:10px">
          <div class="mini-stat"><div class="lbl">Purchased</div><div class="val">${fmtMoney(fin.purTotal)}</div></div>
          <div class="mini-stat"><div class="lbl">Paid</div><div class="val" style="color:var(--ok)">${fmtMoney(fin.purPaid)}</div></div>
          <div class="mini-stat"><div class="lbl">Balance to Pay</div><div class="val" style="color:var(--warn)">${fmtMoney(fin.supplierPayable)}</div></div>
        </div>
        <div class="search-bar"><input id="purSearchInput" class="input" placeholder="Search purchase #, supplier…" value="${esc(purSearch)}" /></div>
        <div id="purListWrap">${renderPurchasesListHtml(state)}</div>`;
    }

    if (stockSub === "suppliers") {
      const sups = state.suppliers || [];
      const rows = sups.map((s) => ({ party: s, ledger: DB.computePartyLedger(s, "supplier", state) }));
      const pTot = rows.reduce((s, r) => s + r.ledger.totalBilled, 0);
      const pPaid = rows.reduce((s, r) => s + r.ledger.totalPaid, 0);
      const pDue = rows.reduce((s, r) => s + Math.max(0, r.ledger.balanceDue), 0);
      return `${subNav}
        <div class="section-head">
          <h2>Suppliers (${sups.length})</h2>
          <div style="display:flex;gap:5px">
            <button class="btn btn-secondary btn-sm" id="newPurchaseBtn" type="button">+ Purchase</button>
            <button class="btn btn-primary btn-sm" id="addSupplierBtn" type="button">+ Add Supplier</button>
          </div>
        </div>
        <div class="summary-row" style="margin-bottom:10px">
          <div class="mini-stat"><div class="lbl">Total Bills</div><div class="val">${fmtMoney(pTot)}</div></div>
          <div class="mini-stat"><div class="lbl">Paid</div><div class="val" style="color:var(--ok)">${fmtMoney(pPaid)}</div></div>
          <div class="mini-stat"><div class="lbl">Balance to Pay</div><div class="val" style="color:var(--warn)">${fmtMoney(pDue)}</div></div>
        </div>
        <div class="chips" style="margin-bottom:8px">
          <button class="chip ${supFilter === "all" ? "active" : ""}" data-sup-filter="all" type="button">All (${sups.length})</button>
          <button class="chip ${supFilter === "due" ? "active" : ""}" data-sup-filter="due" type="button">To Pay Only</button>
        </div>
        <div class="search-bar"><input id="supSearchInput" class="input" placeholder="Search supplier name, phone, GSTIN…" value="${esc(supSearch)}" /></div>
        <div id="supListWrap">${renderPartyDirectoryHtml("supplier", state, supSearch)}</div>`;
    }

    if (stockSub === "reorder") {
      return `${subNav}
        <div class="section-head"><h2>Low Stock & High Sales</h2>
          <div style="display:flex;gap:6px">
            <button class="btn btn-secondary btn-sm" id="copyReorderBtn" type="button">Copy List</button>
            <button class="btn btn-primary btn-sm" id="newPurFromReorder" type="button">+ Purchase</button>
          </div>
        </div>
        ${reorderList.length ? reorderList.map((it) => `
          <div class="rec-card">
            <div class="rec-top">
              <div>
                <div class="rec-title">${esc(it.name)}</div>
                <div class="rec-meta">Current: <b>${it.stock}</b> ${esc(it.unit || "pcs")} · Alert: ${it.lowStock} · Sold (30d): <b>${it.sold30}</b></div>
                <div><span class="badge ${it.priority === "Urgent" ? "urgent" : it.priority === "Reorder" ? "low" : "partial"}">${it.priority}</span></div>
              </div>
              <div class="rec-amount">
                <div class="total" style="color:#ff9c5c">Order ${it.suggestedQty}</div>
                <div class="muted">${esc(it.unit || "pcs")}</div>
              </div>
            </div>
          </div>`).join("") : `<div class="empty-state">All items are well stocked!</div>`}`;
    }

    const cats = ["All", ...new Set(state.items.map((i) => i.category || "General"))];
    return `${subNav}
      <div class="section-head"><h2>Items Catalog</h2>
        <div style="display:flex;gap:5px">
          <button class="btn btn-secondary btn-sm" id="syncSheetItemsBtn" type="button">Sync Sheet</button>
          ${!state.items.length ? `<button class="btn btn-secondary btn-sm" id="loadStarterBtn" type="button">Starters</button>` : ""}
          <button class="btn btn-primary btn-sm" id="newItemBtn" type="button">+ Add</button>
        </div>
      </div>
      <div class="search-bar"><input id="itemSearchInput" class="input" placeholder="Search item name, HSN, category…" value="${esc(itemSearch)}" /></div>
      <div class="chips">${cats.map((c) => `<button class="chip ${itemCategory === c ? "active" : ""}" data-item-cat="${esc(c)}" type="button">${esc(c)}</button>`).join("")}</div>
      <div id="itemListWrap">${renderItemsListHtml(state)}</div>`;
  }

  function renderPurchasesListHtml(state) {
    const q = purSearch.trim().toLowerCase();
    const list = state.purchases.filter((p) => !q || String(p.purchaseNo || "").toLowerCase().includes(q) || String(p.supplierName || "").toLowerCase().includes(q) || String(p.supplierBillNo || "").toLowerCase().includes(q));
    if (!list.length) return `<div class="empty-state">No purchase bills yet. Adding a purchase auto-increases stock!</div>`;
    return list.map((p) => {
      const photos = DB.normalizePhotos(p);
      return `
      <div class="rec-card ${p.status === "Cancelled" ? "cancelled" : ""}">
        <div class="rec-top">
          <div class="rec-left">
            ${photos[0] ? `<img src="${esc(photos[0])}" class="rec-thumb" data-zoom="${esc(photos[0])}" data-ztitle="${esc(p.purchaseNo)}" alt="Purchase" />` : ""}
            <div>
              <div class="rec-title">${esc(p.purchaseNo)} · ${esc(p.supplierName || "Supplier")}</div>
              <div class="rec-meta">${esc(p.date || "")} ${p.supplierBillNo ? "· Inv #" + esc(p.supplierBillNo) : ""}${photos.length > 1 ? ` · 📷 ${photos.length} photos` : ""}</div>
              <div>${statusBadge(p)}<span class="badge info">${esc(p.paymentMethod || "Unpaid")}</span></div>
            </div>
          </div>
          <div class="rec-amount">
            <div class="total">${fmtMoney(p.total)}</div>
            ${p.balanceDue > 0 && p.status !== "Cancelled" ? `<div class="due">Payable: ${fmtMoney(p.balanceDue)}</div>` : ""}
          </div>
        </div>
        <div class="muted">${esc(p.itemsSummary || DB.buildItemsSummary(p.items))}</div>
        <div class="rec-actions">
          <button class="btn btn-primary btn-sm" data-view-pur="${esc(p.id)}" type="button">View</button>
          ${Number(p.balanceDue || 0) > 0 && p.status !== "Cancelled" ? `<button class="btn btn-primary btn-sm" style="background:#16a34a;border-color:#16a34a" data-mark-paid-pur="${esc(p.id)}" type="button">✅ Paid</button>` : ""}
          <button class="btn btn-secondary btn-sm" data-photo-pur="${esc(p.id)}" type="button">📷 Photo</button>
          <button class="btn btn-secondary btn-sm" data-edit-pur="${esc(p.id)}" type="button">Edit</button>
          ${p.status !== "Cancelled" ? `<button class="btn btn-secondary btn-sm" data-cancel-pur="${esc(p.id)}" type="button">Cancel</button>` : ""}
          <button class="btn btn-danger btn-sm" data-delete-pur="${esc(p.id)}" type="button">Delete</button>
        </div>
      </div>`;
    }).join("");
  }

  function openMarkPurchasePaidModal(pur, onDone) {
    if (!pur) return;
    const due = Math.max(0, Number(pur.balanceDue || 0));
    if (due <= 0) return showToast("This purchase bill is already fully paid!");
    let method = "Cash";

    const renderPayModal = () => {
      openModal(
        `Mark Paid — ${pur.purchaseNo}`,
        `<div class="pur-view-card" style="margin-bottom:12px">
           <div style="font-weight:800;font-size:14px">${esc(pur.supplierName || "Supplier")}</div>
           <div class="muted">Bill Total: ${fmtMoney(pur.total)} · Already Paid: ${fmtMoney(pur.paidAmount || 0)}</div>
           <div style="font-weight:800;color:var(--danger,#dc2626);margin-top:4px">Balance Payable: ${fmtMoney(due)}</div>
         </div>
         <div class="field">
           <label>Payment Amount (₹)</label>
           <input id="mpPurAmt" class="input" type="number" step="any" min="0.01" max="${due}" value="${due.toFixed(2)}" />
         </div>
         <div class="field">
           <label>Payment Mode</label>
           <div class="chips" style="margin:4px 0 0;padding:0;gap:8px">
             <button class="chip ${method === "Cash" ? "active" : ""}" data-mp-mode="Cash" type="button" style="flex:1;min-height:42px;font-size:13.5px;font-weight:700">💵 Cash</button>
             <button class="chip ${method === "UPI" ? "active" : ""}" data-mp-mode="UPI" type="button" style="flex:1;min-height:42px;font-size:13.5px;font-weight:700">📱 UPI</button>
             <button class="chip ${method === "Bank/Cheque" ? "active" : ""}" data-mp-mode="Bank/Cheque" type="button" style="flex:1;min-height:42px;font-size:13.5px;font-weight:700">🏦 Bank</button>
           </div>
         </div>
         <div class="field">
           <label>Note / UTR Ref (optional)</label>
           <input id="mpPurNote" class="input" placeholder="e.g. GPay ref / cheque no." value="" />
         </div>
         <div style="display:flex;gap:8px;margin-top:12px">
           <button id="mpPurCancelBtn" class="btn btn-secondary" style="flex:1" type="button">Cancel</button>
           <button id="mpPurSaveBtn" class="btn btn-primary" style="flex:2;background:#16a34a;border-color:#16a34a" type="button">Confirm Paid (${esc(method)})</button>
         </div>`
      );
      document.querySelectorAll("[data-mp-mode]").forEach((btn) =>
        btn.addEventListener("click", () => {
          method = btn.dataset.mpMode;
          document.querySelectorAll("[data-mp-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mpMode === method));
          const saveBtn = $("#mpPurSaveBtn");
          if (saveBtn) saveBtn.textContent = `Confirm Paid (${method})`;
        })
      );
      if ($("#mpPurCancelBtn")) $("#mpPurCancelBtn").addEventListener("click", () => (typeof onDone === "function" ? onDone(pur) : closeModal()));
      if ($("#mpPurSaveBtn")) {
        $("#mpPurSaveBtn").addEventListener("click", () => {
          const amt = Math.round(Number($("#mpPurAmt").value || 0) * 100) / 100;
          if (!Number.isFinite(amt) || amt <= 0) return showToast("Enter a valid payment amount.");
          const latest = (DB.getState().purchases || []).find((x) => x.id === pur.id) || pur;
          const total = Number(latest.total || 0);
          const oldCash = Number(latest.cashPaid || 0);
          const oldUpi = Number(latest.upiPaid || 0);
          const oldPaid = Number(latest.paidAmount || oldCash + oldUpi || 0);
          const payAmt = Math.min(amt, Math.max(0, total - oldPaid));
          const newCash = Math.round((oldCash + (method === "Cash" ? payAmt : 0)) * 100) / 100;
          const newUpi = Math.round((oldUpi + (method === "UPI" ? payAmt : 0)) * 100) / 100;
          const newPaid = Math.round(Math.min(total, oldPaid + payAmt) * 100) / 100;
          const newBal = Math.round(Math.max(0, total - newPaid) * 100) / 100;
          const newMethod =
            newCash > 0 && newUpi > 0
              ? "Split"
              : method === "Bank/Cheque" && newCash === 0 && newUpi === 0
              ? "Bank/Cheque"
              : newUpi > 0
              ? "UPI"
              : newCash > 0
              ? "Cash"
              : method;
          const refNote = ($("#mpPurNote") && $("#mpPurNote").value.trim()) || "";
          const stampLine = `Paid ${fmtMoney(payAmt)} via ${method}${refNote ? ` (${refNote})` : ""} on ${todayStr()}`;
          const updated = {
            ...latest,
            cashPaid: newCash,
            upiPaid: newUpi,
            paidAmount: newPaid,
            balanceDue: newBal,
            paymentMethod: newMethod,
            note: latest.note ? `${latest.note}\n${stampLine}` : stampLine,
          };
          DB.upsertRecord("purchases", updated, `Marked ${latest.purchaseNo} paid ${fmtMoney(payAmt)} (${method})`);
          showToast(newBal <= 0 ? `${latest.purchaseNo} marked Paid (${method})!` : `Recorded ${fmtMoney(payAmt)} (${method}) · Due ${fmtMoney(newBal)}`);
          if (typeof onDone === "function") onDone(updated);
          else closeModal();
        });
      }
    };
    renderPayModal();
  }

  function quickUploadPurchasePhotos(pur, onDone) {
    if (!pur) return;
    openModal(
      `Upload Bill Photo — ${pur.purchaseNo}`,
      `<div style="font-size:13px;color:var(--muted);margin-bottom:12px">Add one or more photos of the supplier bill for <b>${esc(pur.supplierName || "Supplier")}</b>. Photos upload to Google Drive and save automatically.</div>
       <div style="display:flex;flex-direction:column;gap:10px">
         <label class="btn btn-primary" style="width:100%;justify-content:center;cursor:pointer">
           📷 Take Photo (Camera)
           <input id="quickPurCam" type="file" accept="image/*" capture="environment" style="display:none" />
         </label>
         <label class="btn btn-secondary" style="width:100%;justify-content:center;cursor:pointer">
           🖼 Upload from Gallery (Multiple)
           <input id="quickPurGal" type="file" accept="image/*" multiple style="display:none" />
         </label>
       </div>
       <div id="quickPurStatus" class="muted" style="margin-top:10px;text-align:center"></div>`
    );
    const runUpload = async (fileList) => {
      const files = Array.from(fileList || []);
      if (!files.length) return;
      const latest = (DB.getState().purchases || []).find((x) => x.id === pur.id) || pur;
      const photos = [...DB.normalizePhotos(latest)];
      const statusEl = $("#quickPurStatus");
      let uploaded = 0;
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (statusEl) statusEl.textContent = `Uploading ${i + 1} of ${files.length}…`;
        const res = await DB.uploadPhoto(file, "Purchase Bills", `${latest.purchaseNo}-${Date.now()}-${i}.jpg`);
        if (res.ok && res.photoUrl) {
          photos.push(res.photoUrl);
          uploaded++;
        } else {
          showToast(res.error || `Failed to upload ${file.name}`);
        }
      }
      if (uploaded > 0) {
        const updated = { ...latest, photoUrls: photos, photoUrl: photos[0] || "" };
        DB.upsertRecord("purchases", updated, `Added ${uploaded} photo(s) to ${latest.purchaseNo}`);
        showToast(`Saved ${uploaded} bill photo${uploaded > 1 ? "s" : ""}!`);
        if (typeof onDone === "function") onDone(updated);
        else closeModal();
      } else if (statusEl) {
        statusEl.textContent = "No photos were uploaded.";
      }
    };
    const camEl = $("#quickPurCam");
    const galEl = $("#quickPurGal");
    if (camEl) camEl.addEventListener("change", (e) => runUpload(e.target.files));
    if (galEl) galEl.addEventListener("change", (e) => runUpload(e.target.files));
  }

  function openPurchaseViewModal(pur) {
    if (!pur) return;
    const drawPurView = (current) => {
      const photos = DB.normalizePhotos(current);
      const items = current.items || [];
      const paidCash = Number(current.cashPaid || 0);
      const paidUpi = Number(current.upiPaid || 0);
      const paidTotal = Number(current.paidAmount || paidCash + paidUpi || 0);
      const balance = Number(current.balanceDue || 0);

      const photosHtml = photos.length
        ? `<div class="photo-strip" style="margin-top:6px">
             ${photos.map((u, idx) => `
               <div class="photo-chip" style="width:74px;height:74px">
                 <img src="${esc(u)}" data-pv-zoom="${esc(u)}" alt="Bill proof ${idx + 1}" />
                 <button type="button" class="photo-rm" data-pv-rm-photo="${idx}" title="Remove photo">×</button>
               </div>`).join("")}
           </div>`
        : `<div class="muted" style="font-size:12px;margin-top:4px">No bill proof photo uploaded yet.</div>`;

      const body = `
        <div class="pur-view-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px">
            <div>
              <div style="font-size:15px;font-weight:800">${esc(current.purchaseNo)}</div>
              <div class="muted">${esc(current.date || "")} ${current.supplierBillNo ? "· Supplier Inv #" + esc(current.supplierBillNo) : ""}</div>
            </div>
            <div>${statusBadge(current)}<span class="badge info">${esc(current.paymentMethod || "Unpaid")}</span></div>
          </div>
          <div class="pur-view-grid">
            <div><b>Supplier:</b> ${esc(current.supplierName || "Supplier")}</div>
            ${current.supplierPhone ? `<div><b>Phone:</b> ${esc(current.supplierPhone)}</div>` : ""}
            ${current.supplierAddress ? `<div><b>Address:</b> ${esc(current.supplierAddress)}</div>` : ""}
            ${current.supplierGstin ? `<div><b>GSTIN:</b> ${esc(current.supplierGstin)}</div>` : ""}
          </div>
        </div>

        <div class="pur-view-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <div style="font-weight:700;font-size:13px">Bill Proof Photos (${photos.length})</div>
            <button id="pvUploadBtn" class="btn btn-secondary btn-sm" type="button">📷 Upload Photo</button>
          </div>
          ${photosHtml}
        </div>

        <div class="pur-view-table-wrap">
          <table class="pur-view-table">
            <thead>
              <tr>
                <th style="width:28px">#</th>
                <th>Item</th>
                <th>HSN</th>
                <th class="num">Qty</th>
                <th class="num">Cost</th>
                <th class="num">MRP</th>
                <th class="num">Sell Price</th>
                <th class="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              ${items.length ? items.map((l, i) => {
                const qty = Number(l.qty || 0);
                const cost = Number(l.costPrice ?? l.price ?? 0);
                const mrp = Number(l.mrp || 0);
                const sell = Number(l.sellingPrice ?? l.sellPrice ?? 0);
                return `<tr>
                  <td>${i + 1}</td>
                  <td><b>${esc(l.name || "")}</b></td>
                  <td>${esc(l.hsn || l.sku || "—")}</td>
                  <td class="num">${qty} ${esc(l.unit || "pcs")}</td>
                  <td class="num">${fmtMoney(cost)}</td>
                  <td class="num">${mrp > 0 ? fmtMoney(mrp) : "—"}</td>
                  <td class="num">${sell > 0 ? fmtMoney(sell) : "—"}</td>
                  <td class="num"><b>${fmtMoney(qty * cost)}</b></td>
                </tr>`;
              }).join("") : `<tr><td colspan="8" style="text-align:center;color:var(--muted)">No items recorded.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="pur-view-totals">
          <div class="pur-view-trow"><span>Subtotal</span><span>${fmtMoney(current.subtotal !== undefined ? current.subtotal : current.total)}</span></div>
          ${current.taxEnabled ? `<div class="pur-view-trow"><span>GST (${Number(current.gstRate || 0)}%)</span><span>${fmtMoney(Number(current.cgst || 0) + Number(current.sgst || 0))}</span></div>` : ""}
          <div class="pur-view-trow grand"><span>Grand Total</span><span>${fmtMoney(current.total)}</span></div>
          <div class="pur-view-trow"><span>Paid ${paidCash > 0 && paidUpi > 0 ? `(Cash ${fmtMoney(paidCash)} + UPI ${fmtMoney(paidUpi)})` : `(${esc(current.paymentMethod || "Unpaid")})`}</span><span>${fmtMoney(paidTotal)}</span></div>
          <div class="pur-view-trow" style="font-weight:800;color:${balance > 0 ? "var(--danger, #dc2626)" : "#15803d"}"><span>Balance Payable</span><span>${fmtMoney(balance)}</span></div>
        </div>

        ${current.note ? `<div class="pur-view-card" style="font-size:12.5px;white-space:pre-wrap"><b>Notes:</b> ${esc(current.note)}</div>` : ""}

        <div class="pur-view-actions">
          ${balance > 0 && current.status !== "Cancelled" ? `<button id="pvMarkPaidBtn" class="btn btn-primary btn-sm" style="background:#16a34a;border-color:#16a34a" type="button">✅ Mark Paid</button>` : ""}
          <button id="pvPrintBtn" class="btn btn-secondary btn-sm" type="button">A4 Print</button>
          <button id="pvPhotoBtn2" class="btn btn-secondary btn-sm" type="button">📷 Upload Photo</button>
          <button id="pvEditBtn" class="btn btn-primary btn-sm" type="button">Edit</button>
          <button id="pvCloseBtn" class="btn btn-secondary btn-sm" type="button">Close</button>
        </div>
      `;

      openModal(`Purchase Bill — ${current.purchaseNo}`, body);
      document.querySelectorAll("[data-pv-zoom]").forEach((img) =>
        img.addEventListener("click", () => openPhotoZoom(img.dataset.pvZoom, current.purchaseNo))
      );
      document.querySelectorAll("[data-pv-rm-photo]").forEach((btn) =>
        btn.addEventListener("click", () => {
          if (!confirm("Remove this bill photo?")) return;
          const next = [...DB.normalizePhotos(current)];
          next.splice(Number(btn.dataset.pvRmPhoto), 1);
          const updated = { ...current, photoUrls: next, photoUrl: next[0] || "" };
          DB.upsertRecord("purchases", updated, `Removed photo from ${current.purchaseNo}`);
          drawPurView(updated);
        })
      );
      const triggerUpload = () => quickUploadPurchasePhotos(current, (updated) => drawPurView(updated));
      if ($("#pvUploadBtn")) $("#pvUploadBtn").addEventListener("click", triggerUpload);
      if ($("#pvPhotoBtn2")) $("#pvPhotoBtn2").addEventListener("click", triggerUpload);
      if ($("#pvMarkPaidBtn")) $("#pvMarkPaidBtn").addEventListener("click", () => openMarkPurchasePaidModal(current, (updated) => drawPurView(updated)));
      if ($("#pvPrintBtn")) $("#pvPrintBtn").addEventListener("click", () => printA4(current, false, true));
      if ($("#pvEditBtn")) $("#pvEditBtn").addEventListener("click", () => openDocEditor("purchase", current));
      if ($("#pvCloseBtn")) $("#pvCloseBtn").addEventListener("click", () => closeModal());
    };
    drawPurView(pur);
  }

  function renderReportsTab(state) {
    const [from, to] = getRangeBounds(reportRange);
    const fin = DB.computeFinancialSummary(state, from, to);
    const salesBilled = fin.salesBilled;
    const salesCollected = fin.salesCollected;
    const receivables = fin.receivables;
    const salesCgst = fin.salesCgst;
    const salesSgst = fin.salesSgst;
    const purTotal = fin.purTotal;
    const purGst = fin.purGst;
    const expTotal = fin.expTotal;
    const netProfitCash = fin.netProfitCash;
    const netProfitBilled = fin.netProfitBilled;
    const bills = { length: fin.billsCount };
    const purchases = { length: fin.purchasesCount };
    const expenses = { length: fin.expensesCount };

    return `
      <div class="section-head">
        <h2>Profit & Loss Reports</h2>
        <button class="btn btn-secondary btn-sm" id="exportReportCsvBtn" type="button">CSV</button>
      </div>
      <div class="chips">
        ${[["today", "Today"], ["week", "7 Days"], ["month", "This Month"], ["year", "This Year"], ["all", "All Time"], ["custom", "Custom"]]
          .map(([k, l]) => `<button class="chip ${reportRange === k ? "active" : ""}" data-rep-range="${k}" type="button">${l}</button>`).join("")}
      </div>
      ${reportRange === "custom" ? `<div class="row-2" style="margin-bottom:10px"><input id="repFrom" class="input" type="date" value="${esc(reportFrom)}"/><input id="repTo" class="input" type="date" value="${esc(reportTo)}"/></div>` : ""}
      <div class="muted" style="margin-bottom:10px">Period: <b>${from === "0000-01-01" ? "All Time" : from + " to " + to}</b></div>

      <div class="kpi-grid">
        <div class="kpi-card income"><div class="kpi-label">Sales (Collected)</div><div class="kpi-value">${fmtMoney(salesCollected)}</div><div class="muted">Billed: ${fmtMoney(salesBilled)}</div></div>
        <div class="kpi-card ${fin.grossSalesProfit >= 0 ? "income" : "expense"}"><div class="kpi-label">Sales Profit (Margin)</div><div class="kpi-value">${fmtMoney(fin.grossSalesProfit)}</div><div class="muted">${fin.costedLines ? `${fin.costedLines} costed line(s)` : "Add Cost in Purchase"}</div></div>
        <div class="kpi-card accent"><div class="kpi-label">Purchases</div><div class="kpi-value">${fmtMoney(purTotal)}</div><div class="muted">${purchases.length} bills</div></div>
        <div class="kpi-card expense"><div class="kpi-label">Expenses</div><div class="kpi-value">${fmtMoney(expTotal)}</div><div class="muted">${expenses.length} entries</div></div>
        <div class="kpi-card ${netProfitCash >= 0 ? "income" : "expense"}"><div class="kpi-label">Net Cash Flow</div><div class="kpi-value">${fmtMoney(netProfitCash)}</div><div class="muted">Billed P&L: ${fmtMoney(netProfitBilled)}</div></div>
      </div>

      <div class="card">
        <h2 style="font-size:15px;margin:0 0 8px">GST Summary</h2>
        <div class="summary-row">
          <div class="mini-stat"><div class="lbl">CGST Out</div><div class="val">${fmtMoney(salesCgst)}</div></div>
          <div class="mini-stat"><div class="lbl">SGST Out</div><div class="val">${fmtMoney(salesSgst)}</div></div>
          <div class="mini-stat"><div class="lbl">Input GST</div><div class="val" style="color:var(--accent)">${fmtMoney(purGst)}</div></div>
        </div>
        <div class="muted" style="margin-top:8px">Receivables in period: <b>${fmtMoney(receivables)}</b> · Bills count: <b>${bills.length}</b></div>
      </div>
    `;
  }

  function renderExpensesTab(state) {
    const subNav = `
      <div class="subtabs">
        <button class="subtab-btn ${expSub === "expenses" ? "active" : ""}" data-exp-sub="expenses" type="button">Expenses (${state.expenses.length})</button>
        <button class="subtab-btn ${expSub === "warranty" ? "active" : ""}" data-exp-sub="warranty" type="button">Warranty Lookup</button>
      </div>`;

    if (expSub === "warranty") {
      const q = warSearch.trim().toLowerCase();
      const entries = [];
      state.bills.forEach((b) => {
        if (b.status === "Cancelled") return;
        (b.items || []).forEach((l) => {
          if (!l.warranty) return;
          const until = l.warrantyUntil || DB.computeWarrantyUntil(b.date, l.warranty);
          const match = !q || String(b.customerPhone || "").toLowerCase().includes(q) || String(b.customerName || "").toLowerCase().includes(q) || String(b.billNo || "").toLowerCase().includes(q) || String(l.name || "").toLowerCase().includes(q);
          if (match) entries.push({ billNo: b.billNo, date: b.date, customerName: b.customerName, customerPhone: b.customerPhone, item: l.name, warranty: l.warranty, until });
        });
      });
      const today = todayStr();
      return `${subNav}
        <div class="section-head"><h2>Warranty Lookup</h2></div>
        <div class="search-bar"><input id="warSearchInput" class="input" placeholder="Search phone, bill #, or item…" value="${esc(warSearch)}" /></div>
        <div id="warListWrap">${renderWarrantyListHtml(state)}</div>`;
    }

    return `${subNav}
      <div class="section-head"><h2>Expenses</h2><button class="btn btn-primary btn-sm" id="newExpenseBtn" type="button">+ Expense</button></div>
      <div class="search-bar"><input id="expSearchInput" class="input" placeholder="Search expense…" value="${esc(expSearch)}" /></div>
      <div id="expListWrap">${renderExpensesListHtml(state)}</div>`;
  }

  function renderExpensesListHtml(state) {
    const q = expSearch.trim().toLowerCase();
    const list = state.expenses.filter((e) => !q || String(e.title || "").toLowerCase().includes(q) || String(e.category || "").toLowerCase().includes(q));
    return list.length ? list.map((e) => `
      <div class="rec-card">
        <div class="rec-top">
          <div><div class="rec-title">${esc(e.title)}</div><div class="rec-meta">${esc(e.date)} · ${esc(e.category)} · ${esc(e.paymentMethod)}</div></div>
          <div class="rec-amount"><div class="total" style="color:var(--danger, #dc2626)">${fmtMoney(e.amount)}</div></div>
        </div>
        <div class="rec-actions">
          <button class="btn btn-secondary btn-sm" data-edit-exp="${esc(e.id)}" type="button">Edit</button>
          <button class="btn btn-danger btn-sm" data-delete-exp="${esc(e.id)}" type="button">Delete</button>
        </div>
      </div>`).join("") : `<div class="empty-state">No expenses logged yet.</div>`;
  }

  // ---------- Unified Editor: Bill / Estimate / Purchase ----------
  function openDocEditor(type, existingDoc, prefillParty) {
    const isBill = type === "bill";
    const isPur = type === "purchase";
    const isEst = type === "estimate";
    const s = DB.getState().settings || {};
    const noField = isBill ? "billNo" : isPur ? "purchaseNo" : "estimateNo";
    const pfx = isBill ? s.billPrefix || "PE" : isPur ? s.purchasePrefix || "PUR" : s.estimatePrefix || "EST";
    const col = isBill ? "bills" : isPur ? "purchases" : "estimates";

    const doc = existingDoc
      ? JSON.parse(JSON.stringify(existingDoc))
      : {
          id: genId(isBill ? "bill" : isPur ? "pur" : "est"),
          [noField]: nextNumber(col, pfx, noField),
          supplierBillNo: "",
          date: todayStr(),
          [isPur ? "supplierId" : "customerId"]: "",
          [isPur ? "supplierName" : "customerName"]: "",
          [isPur ? "supplierPhone" : "customerPhone"]: "",
          [isPur ? "supplierAddress" : "customerAddress"]: "",
          [isPur ? "supplierGstin" : "customerGstin"]: "",
          items: [],
          discountType: "flat",
          discountValue: 0,
          taxEnabled: Boolean(s.taxEnabled),
          taxMode: s.defaultTaxMode || "exclusive",
          gstRate: Number(s.gstRate || 18),
          paidAmount: 0,
          cashPaid: 0,
          upiPaid: 0,
          commissionType: "percent",
          commissionValue: 0,
          commissionAmount: 0,
          paymentMethod: "Unpaid",
          status: "Active",
          hidePrices: isEst ? Boolean(s.defaultEstimateHidePrices) : false,
          manualTotal: 0,
          photoUrl: "",
          photoUrls: [],
          note: isPur ? (s.purchaseNote || "") : isEst ? (s.estimateRegards || "Thank you for inquiring with POPY ELECTRICALS. Looking forward to serving you!") : (s.billRegards || s.defaultNote || ""),
          ...(prefillParty || {}),
        };

    const makeBlankLine = () => ({ itemId: null, name: "", qty: 1, unit: "pcs", mrp: 0, price: 0, ...(isPur ? { sellPrice: "" } : {}), warranty: "" });
    const isBlankLine = (l) => !l || (!l.itemId && !String(l.name || "").trim() && Number(l.price || 0) === 0);
    const pushFilledLine = (lineObj) => {
      doc.items.push(lineObj);
    };

    const renderBody = () => {
      const t = computeDocTotals(doc.items, doc.discountType, doc.discountValue, doc.taxEnabled, doc.gstRate, doc.paidAmount, doc.taxMode);
      openModal(
        `${existingDoc ? "Edit" : "New"} ${isBill ? "Bill" : isPur ? "Purchase Bill" : "Estimate"} — ${doc[noField]}`,
        `
          <div class="row-2">
            <div class="field"><label>Date</label><input id="docDate" class="input" type="date" value="${esc(doc.date)}" /></div>
            <div class="field"><label>Number</label><input id="docNo" class="input" value="${esc(doc[noField])}" /></div>
          </div>
          <div class="picker-wrap">
            <div class="row-2">
              <div class="field"><label>${isPur ? "Supplier Name" : "Customer Name"} (type to search)</label><input id="docPartyName" name="popy_party_lookup" class="input" autocomplete="nope" spellcheck="false" data-lpignore="true" data-1p-ignore="true" value="${esc(isPur ? doc.supplierName : doc.customerName)}" /></div>
              <div class="field"><label>Phone</label><input id="docPartyPhone" name="popy_party_tel" class="input" type="tel" autocomplete="nope" data-lpignore="true" value="${esc(isPur ? doc.supplierPhone : doc.customerPhone)}" /></div>
            </div>
            <div id="docPartyDropdown" class="picker-dropdown hidden" style="top:100%;margin-top:2px"></div>
          </div>
          <div id="creditWarnBanner"></div>
          <div class="field"><label>Address (auto-filled from ${isPur ? "supplier" : "buyer"})</label><input id="docPartyAddr" name="popy_party_loc" class="input" autocomplete="nope" spellcheck="false" data-lpignore="true" placeholder="Address" value="${esc(isPur ? doc.supplierAddress || "" : doc.customerAddress || "")}" /></div>
          ${isPur ? `<div class="field"><label>Supplier Invoice #</label><input id="docSupBillNo" class="input" value="${esc(doc.supplierBillNo || "")}" /></div>
            <div class="field"><label>Quick Bill Total (₹) — optional if you only attach bill photo</label><input id="docManualTotal" class="input" type="number" step="any" placeholder="Leave 0 when adding items below" value="${doc.manualTotal || ""}" /></div>` : ""}
          ${isEst ? `<div class="switch-row">
            <div><div style="font-weight:700;font-size:13px">Hide Unit Prices (Anti-Competitor)</div><div class="muted">Show only Item Name, Qty & Grand Total</div></div>
            <input id="docHidePrices" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${doc.hidePrices ? "checked" : ""}/>
          </div>` : ""}

          ${(() => {
            const allItems = DB.getState().items || [];
            return `
              <div class="add-items-panel">
                <div class="add-items-label">
                  <span>⚡ Add Items</span>
                  <span style="font-size:11px;font-weight:700;opacity:0.85;text-transform:none;letter-spacing:0">${allItems.length} in catalog</span>
                </div>
                <div class="picker-wrap">
                  <input id="docItemSearch" name="popy_item_lookup" class="input" placeholder="Search item name or HSN to add…" autocomplete="nope" spellcheck="false" data-lpignore="true" />
                  <div id="docItemDropdown" class="picker-dropdown hidden"></div>
                </div>
                <div class="add-items-actions">
                  <button id="docNewItemBtn" class="btn btn-primary btn-sm" type="button">+ New Item</button>
                  <button id="addCustomLineBtn" class="btn btn-secondary btn-sm" type="button">+ Custom Item</button>
                </div>
              </div>`;
          })()}

          <div id="docLinesWrap">
            ${doc.items.map((l, idx) => `
              <div class="line-card" data-line-idx="${idx}">
                <div class="line-head">
                  <input class="input" style="min-height:35px;font-weight:700" data-lf="name" value="${esc(l.name)}" placeholder="Item name" />
                  <span class="line-sub-amt" data-line-sub="${idx}" style="font-weight:800;font-size:13px;white-space:nowrap;color:var(--accent)">= ${fmtMoney(posNum(l.qty) * posNum(l.price))}</span>
                  ${l.itemId ? `<button class="btn btn-secondary btn-sm" data-edit-line-item="${esc(l.itemId)}" title="Edit Item in Catalog" type="button">✎</button>` : ""}
                  <button class="btn btn-danger btn-sm" data-rm-line="${idx}" type="button">✕</button>
                </div>
                ${isPur ? `
                <div class="row-3">
                  <div><label class="muted">Qty</label><div style="display:flex;gap:3px;align-items:center"><button class="btn btn-secondary btn-sm" data-qty-step="-1" data-step-idx="${idx}" type="button" style="min-width:28px;padding:0">−</button><input class="input" style="min-height:35px;text-align:center" type="number" step="any" data-lf="qty" value="${l.qty}" /><button class="btn btn-secondary btn-sm" data-qty-step="1" data-step-idx="${idx}" type="button" style="min-width:28px;padding:0">+</button></div></div>
                  <div><label class="muted">Cost (₹)</label><input class="input" style="min-height:35px" type="number" step="any" data-lf="price" value="${l.price || 0}" /></div>
                  <div><label class="muted">MRP (₹)</label><input class="input" style="min-height:35px" type="number" step="any" data-lf="mrp" value="${l.mrp || 0}" /></div>
                </div>
                <div style="margin-top:6px"><label class="muted">My Selling Price (₹) — optional</label><input class="input" style="min-height:35px" type="number" step="any" data-lf="sellPrice" value="${l.sellPrice !== undefined && l.sellPrice !== "" ? l.sellPrice : ""}" placeholder="Keep existing retail price" /></div>
                ` : `
                <div class="row-3">
                  <div><label class="muted">Qty</label><div style="display:flex;gap:3px;align-items:center"><button class="btn btn-secondary btn-sm" data-qty-step="-1" data-step-idx="${idx}" type="button" style="min-width:28px;padding:0">−</button><input class="input" style="min-height:35px;text-align:center" type="number" step="any" data-lf="qty" value="${l.qty}" /><button class="btn btn-secondary btn-sm" data-qty-step="1" data-step-idx="${idx}" type="button" style="min-width:28px;padding:0">+</button></div></div>
                  <div><label class="muted">MRP</label><input class="input" style="min-height:35px" type="number" step="any" data-lf="mrp" value="${l.mrp || 0}" /></div>
                  <div><label class="muted">Rate (₹)</label><input class="input" style="min-height:35px" type="number" step="any" data-lf="price" value="${l.price || 0}" /></div>
                </div>
                `}
                ${isBill && s.showWarrantyField !== false ? `<div class="muted" style="margin-top:4px">Warranty: <input data-lf="warranty" style="width:74px;background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:2px 6px" value="${esc(l.warranty || "")}" placeholder="e.g. 1y"/></div>` : ""}
              </div>`).join("")}
          </div>

          ${s.showDiscountOnBills !== false ? `<div class="row-2" style="margin-top:8px">
            <div class="field"><label>Discount Type</label><select id="docDiscType" class="select"><option value="flat" ${doc.discountType === "flat" ? "selected" : ""}>Flat (₹)</option><option value="percent" ${doc.discountType === "percent" ? "selected" : ""}>Percent (%)</option></select></div>
            <div class="field"><label>Discount</label><input id="docDiscVal" class="input" type="number" step="any" value="${doc.discountValue}" /></div>
          </div>` : `<input type="hidden" id="docDiscType" value="flat"/><input type="hidden" id="docDiscVal" value="0"/>`}
          <div class="switch-row">
            <div><div style="font-weight:700;font-size:13px">Apply GST (CGST + SGST)</div><div class="muted">${doc.taxMode === "inclusive" ? "GST included inside price (total unchanged)" : "Add GST on top of price"}</div></div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <div class="chips" style="margin:0;padding:0;gap:4px">
                ${[0, 5, 12, 18, 28].map((rate) => `<button class="chip ${(rate === 0 ? !doc.taxEnabled : (doc.taxEnabled && Number(doc.gstRate) === rate)) ? "active" : ""}" data-gst-slab="${rate}" type="button" style="min-height:28px;padding:0 9px;font-size:12px">${rate === 0 ? "Off" : rate + "%"}</button>`).join("")}
              </div>
              <select id="docTaxMode" class="select" style="width:132px;min-height:35px;font-size:12px">
                <option value="exclusive" ${doc.taxMode !== "inclusive" ? "selected" : ""}>Add GST on top</option>
                <option value="inclusive" ${doc.taxMode === "inclusive" ? "selected" : ""}>GST included</option>
              </select>
              <input id="docTaxRate" class="input" style="width:58px;min-height:35px" type="number" min="0" value="${Number(doc.gstRate) || 0}"/>
              <input id="docTaxToggle" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${doc.taxEnabled ? "checked" : ""}/>
            </div>
          </div>

          <div class="totals-box" id="docTotalsBox">
            <div class="totals-line"><span>Subtotal</span><span>${fmtMoney(t.subtotal)}</span></div>
            <div class="totals-line"><span>Discount</span><span>- ${fmtMoney(t.discountAmount)}</span></div>
            ${doc.taxEnabled && doc.taxMode === "inclusive" ? `<div class="totals-line"><span>Taxable Value</span><span>${fmtMoney(t.taxable)}</span></div>` : ""}
            ${doc.taxEnabled ? `<div class="totals-line"><span>CGST (${t.gstRate / 2}%)</span><span>${fmtMoney(t.cgst)}</span></div><div class="totals-line"><span>SGST (${t.gstRate / 2}%)</span><span>${fmtMoney(t.sgst)}</span></div>` : ""}
            <div class="totals-line grand"><span>Grand Total</span><span>${fmtMoney(t.total)}</span></div>
            ${!isEst && t.changeDue > 0 ? `<div class="totals-line" style="color:var(--ok);font-weight:800"><span>Return Change</span><span>${fmtMoney(t.changeDue)}</span></div>` : ""}
            ${!isEst ? `<div class="totals-line due"><span>Balance Due</span><span>${fmtMoney(t.balanceDue)}</span></div>` : ""}
          </div>

          ${!isEst ? `
            <div class="row-2">
              <div class="field"><label>Cash Paid (₹)</label><input id="docCashPaid" class="input" type="number" step="any" value="${doc.cashPaid !== undefined ? doc.cashPaid : (doc.paymentMethod === "Cash" ? doc.paidAmount : 0)}" /></div>
              <div class="field"><label>UPI Paid (₹)</label><input id="docUpiPaid" class="input" type="number" step="any" value="${doc.upiPaid !== undefined ? doc.upiPaid : (doc.paymentMethod === "UPI" ? doc.paidAmount : 0)}" /></div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:9px">
              <button id="markCashPaidBtn" class="btn btn-ok btn-sm" type="button">Full Cash</button>
              <button id="markUpiPaidBtn" class="btn btn-navy btn-sm" type="button">Full UPI + QR</button>
              <button id="markUnpaidBtn" class="btn btn-secondary btn-sm" type="button">Unpaid</button>
            </div>
            <div id="upiQrPreviewWrap"></div>` : ""}

          ${!isEst ? `
            <div class="photo-bar" style="flex-direction:column;align-items:stretch">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                <div style="font-size:12px;font-weight:700">${isPur ? "Purchase Bill Photos" : "Sale Bill Photos"} (Multiple allowed)</div>
                <div style="display:flex;gap:6px">
                  <label class="btn btn-secondary btn-sm" style="cursor:pointer">🖼 Gallery / Files<input id="docPhotoInput" type="file" accept="image/*" multiple hidden /></label>
                  <label class="btn btn-secondary btn-sm" style="cursor:pointer">📷 Camera<input id="docCamInput" type="file" accept="image/*" capture="environment" hidden /></label>
                </div>
              </div>
              <div class="photo-strip" id="docPhotoStrip">
                ${DB.normalizePhotos(doc).map((u, idx) => `<div class="photo-chip"><img src="${esc(u)}" data-doc-zoom="${esc(u)}" alt="Photo"/><button class="photo-rm" data-doc-rm-photo="${idx}" type="button">✕</button></div>`).join("")}
              </div>
            </div>` : ""}

          ${isBill && s.enableCommissionTracker !== false ? `
            <div class="row-2">
              <div class="field"><label>Commission Type (Electrician/Contractor)</label><select id="docCommType" class="select"><option value="percent" ${doc.commissionType === "percent" ? "selected" : ""}>Percent (%)</option><option value="flat" ${doc.commissionType === "flat" ? "selected" : ""}>Flat (₹)</option></select></div>
              <div class="field"><label>Commission Value</label><input id="docCommVal" class="input" type="number" step="any" value="${doc.commissionValue || 0}" /></div>
            </div>` : ""}

          <div class="field"><label>Note / Regards</label><textarea id="docNote" class="textarea">${esc(doc.note || "")}</textarea></div>
          ${isPur ? `<div class="switch-row"><div><div style="font-weight:700;font-size:13px">Sync item details to Items catalog</div><div class="muted">Updates name, price/cost & warranty in Items list</div></div><input id="docSyncItems" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" checked/></div>` : ""}
          <button id="saveDocBtn" class="btn btn-primary" style="width:100%" type="button">Save ${isBill ? "Bill (Deduct Stock)" : isPur ? "Purchase (Add Stock)" : "Estimate"}</button>
        `
      );

      const syncFields = () => {
        doc.date = $("#docDate").value;
        doc[noField] = $("#docNo").value.trim() || doc[noField];
        if (isPur) {
          doc.supplierName = $("#docPartyName").value.trim();
          doc.supplierPhone = $("#docPartyPhone").value.trim();
          if ($("#docPartyAddr")) doc.supplierAddress = $("#docPartyAddr").value.trim();
          if ($("#docSupBillNo")) doc.supplierBillNo = $("#docSupBillNo").value.trim();
          if ($("#docManualTotal")) doc.manualTotal = Number($("#docManualTotal").value || 0);
        } else {
          doc.customerName = $("#docPartyName").value.trim();
          doc.customerPhone = $("#docPartyPhone").value.trim();
          if ($("#docPartyAddr")) doc.customerAddress = $("#docPartyAddr").value.trim();
        }
        if (isEst && $("#docHidePrices")) doc.hidePrices = $("#docHidePrices").checked;
        doc.discountType = $("#docDiscType").value;
        doc.discountValue = Number($("#docDiscVal").value || 0);
        doc.taxEnabled = $("#docTaxToggle").checked;
        if ($("#docTaxMode")) doc.taxMode = $("#docTaxMode").value;
        doc.gstRate = Number($("#docTaxRate").value || 0);
        if (!isEst) {
          doc.cashPaid = Math.max(0, Number($("#docCashPaid").value || 0));
          doc.upiPaid = Math.max(0, Number($("#docUpiPaid").value || 0));
          doc.paidAmount = Math.round((doc.cashPaid + doc.upiPaid) * 100) / 100;
          doc.paymentMethod = doc.cashPaid > 0 && doc.upiPaid > 0 ? "Split" : doc.upiPaid > 0 ? "UPI" : doc.cashPaid > 0 ? "Cash" : "Unpaid";
        }
        if (isBill && $("#docCommType")) {
          doc.commissionType = $("#docCommType").value;
          doc.commissionValue = Number($("#docCommVal").value || 0);
        }
        doc.note = $("#docNote").value;
      };

      const refreshTotals = () => {
        syncFields();
        let nt = computeDocTotals(doc.items, doc.discountType, doc.discountValue, doc.taxEnabled, doc.gstRate, doc.paidAmount, doc.taxMode);
        if (isPur && !doc.items.length && doc.manualTotal > 0) {
          const total = Math.round(doc.manualTotal * 100) / 100;
          const paid = Math.max(0, Number(doc.paidAmount || 0));
          nt = { ...nt, subtotal: total, total, paidAmount: paid, balanceDue: Math.max(0, Math.round((total - paid) * 100) / 100) };
        }
        $("#docTotalsBox").innerHTML = `
          <div class="totals-line"><span>Subtotal</span><span>${fmtMoney(nt.subtotal)}</span></div>
          <div class="totals-line"><span>Discount</span><span>- ${fmtMoney(nt.discountAmount)}</span></div>
          ${doc.taxEnabled && doc.taxMode === "inclusive" ? `<div class="totals-line"><span>Taxable Value</span><span>${fmtMoney(nt.taxable)}</span></div>` : ""}
          ${doc.taxEnabled ? `<div class="totals-line"><span>CGST (${nt.gstRate / 2}%)</span><span>${fmtMoney(nt.cgst)}</span></div><div class="totals-line"><span>SGST (${nt.gstRate / 2}%)</span><span>${fmtMoney(nt.sgst)}</span></div>` : ""}
          <div class="totals-line grand"><span>Grand Total</span><span>${fmtMoney(nt.total)}</span></div>
          ${!isEst && nt.changeDue > 0 ? `<div class="totals-line" style="color:var(--ok);font-weight:800"><span>Return Change</span><span>${fmtMoney(nt.changeDue)}</span></div>` : ""}
          ${!isEst ? `<div class="totals-line due"><span>Balance Due</span><span>${fmtMoney(nt.balanceDue)}</span></div>` : ""}`;
      };

      const updateUpiQr = () => {
        const wrap = $("#upiQrPreviewWrap");
        if (!wrap || isEst) return;
        const upiAmt = Number(doc.upiPaid || 0);
        if (upiAmt <= 0) { wrap.innerHTML = ""; return; }
        const st = DB.getState().settings || {};
        if (!st.upiId) {
          wrap.innerHTML = `<div class="badge unpaid" style="display:block;padding:7px;margin-bottom:8px">Set your UPI ID in Settings → Business Info to generate a live QR code.</div>`;
          return;
        }
        const upiUrl = `upi://pay?pa=${encodeURIComponent(st.upiId)}&pn=${encodeURIComponent(st.upiName || st.businessName || "POPY ELECTRICALS")}&am=${upiAmt.toFixed(2)}&cu=INR&tn=${encodeURIComponent(doc[noField] || "Bill")}`;
        const qrImg = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=6&data=${encodeURIComponent(upiUrl)}`;
        wrap.innerHTML = `<div class="upi-qr-box"><div style="font-weight:800;font-size:13px">Scan to Pay ${fmtMoney(upiAmt)} via UPI</div><img src="${qrImg}" alt="UPI QR"/><div style="font-size:11px;color:#475569">${esc(st.upiId)} · ${esc(doc[noField] || "")}</div></div>`;
      };

      ["#docDiscType", "#docDiscVal", "#docTaxToggle", "#docTaxMode", "#docTaxRate", "#docCashPaid", "#docUpiPaid", "#docManualTotal"].forEach((sel) => {
        const el = $(sel);
        if (el) {
          el.addEventListener("input", () => { refreshTotals(); updateUpiQr(); });
          el.addEventListener("change", () => { refreshTotals(); updateUpiQr(); });
        }
      });
      document.querySelectorAll("[data-gst-slab]").forEach((btn) =>
        btn.addEventListener("click", () => {
          const r = Number(btn.dataset.gstSlab);
          if (r === 0) {
            $("#docTaxToggle").checked = false;
          } else {
            $("#docTaxToggle").checked = true;
            $("#docTaxRate").value = r;
          }
          document.querySelectorAll("[data-gst-slab]").forEach((x) => x.classList.remove("active"));
          btn.classList.add("active");
          refreshTotals();
        })
      );
      openModal._confirmClose = () => (doc.items && doc.items.length ? "Discard unsaved changes?" : "");
      updateUpiQr();

      const calcGrand = () => {
        syncFields();
        const nt = computeDocTotals(doc.items, doc.discountType, doc.discountValue, doc.taxEnabled, doc.gstRate, 0, doc.taxMode);
        return isPur && !doc.items.length && doc.manualTotal > 0 ? Math.round(doc.manualTotal * 100) / 100 : nt.total;
      };
      if ($("#markCashPaidBtn")) $("#markCashPaidBtn").addEventListener("click", () => {
        const tot = calcGrand(); $("#docCashPaid").value = tot; $("#docUpiPaid").value = 0; refreshTotals(); updateUpiQr();
      });
      if ($("#markUpiPaidBtn")) $("#markUpiPaidBtn").addEventListener("click", () => {
        const tot = calcGrand(); $("#docCashPaid").value = 0; $("#docUpiPaid").value = tot; refreshTotals(); updateUpiQr();
      });
      if ($("#markUnpaidBtn")) $("#markUnpaidBtn").addEventListener("click", () => {
        $("#docCashPaid").value = 0; $("#docUpiPaid").value = 0; refreshTotals(); updateUpiQr();
      });

      const handleDocFiles = async (fileList) => {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        doc.photoUrls = DB.normalizePhotos(doc);
        for (const file of files) {
          showToast(`Uploading ${file.name}…`);
          const res = await DB.uploadPhoto(file, isPur ? "Purchase Bills" : "Sale Bills", `${doc[noField]}-${Date.now()}.jpg`);
          if (res.ok) {
            doc.photoUrls.push(res.photoUrl);
            doc.photoUrl = doc.photoUrls[0];
          } else showToast(res.error || "Photo upload failed");
        }
        renderBody();
      };
      if ($("#docPhotoInput")) $("#docPhotoInput").addEventListener("change", (e) => handleDocFiles(e.target.files));
      if ($("#docCamInput")) $("#docCamInput").addEventListener("change", (e) => handleDocFiles(e.target.files));
      document.querySelectorAll("[data-doc-rm-photo]").forEach((btn) =>
        btn.addEventListener("click", () => {
          doc.photoUrls = DB.normalizePhotos(doc);
          doc.photoUrls.splice(Number(btn.dataset.docRmPhoto), 1);
          doc.photoUrl = doc.photoUrls[0] || "";
          renderBody();
        })
      );
      document.querySelectorAll("[data-doc-zoom]").forEach((img) =>
        img.addEventListener("click", () => openPhotoZoom(img.dataset.docZoom, doc[noField]))
      );

      document.querySelectorAll("[data-line-idx]").forEach((card) => {
        const idx = Number(card.dataset.lineIdx);
        card.querySelectorAll("[data-lf]").forEach((inp) => {
          if (inp.type === "number") inp.addEventListener("focus", () => { try { inp.select(); } catch (e) {} });
          inp.addEventListener("input", () => {
            const f = inp.dataset.lf;
            if (f === "name" || f === "warranty") doc.items[idx][f] = inp.value;
            else if (f === "sellPrice") doc.items[idx][f] = inp.value === "" ? "" : Number(inp.value);
            else doc.items[idx][f] = Number(inp.value || 0);
            const subEl = card.querySelector(`[data-line-sub="${idx}"]`);
            if (subEl) subEl.textContent = `= ${fmtMoney(posNum(doc.items[idx].qty) * posNum(doc.items[idx].price))}`;
            refreshTotals();
          });
        });
      });

      document.querySelectorAll("[data-qty-step]").forEach((btn) =>
        btn.addEventListener("click", () => {
          syncFields();
          const idx = Number(btn.dataset.stepIdx);
          const step = Number(btn.dataset.qtyStep || 0);
          if (!doc.items[idx]) return;
          doc.items[idx].qty = Math.max(0.1, Math.round((Number(doc.items[idx].qty || 0) + step) * 1000) / 1000);
          const qtyInp = document.querySelector(`[data-line-idx="${idx}"] [data-lf="qty"]`);
          const subEl = document.querySelector(`[data-line-sub="${idx}"]`);
          if (qtyInp) qtyInp.value = doc.items[idx].qty;
          if (subEl) subEl.textContent = `= ${fmtMoney(posNum(doc.items[idx].qty) * posNum(doc.items[idx].price))}`;
          refreshTotals();
        })
      );

      document.querySelectorAll("[data-edit-line-item]").forEach((btn) =>
        btn.addEventListener("click", () => {
          syncFields();
          const it = DB.getState().items.find((x) => x.id === btn.dataset.editLineItem);
          if (it) openItemEditor(it, (updated) => {
            if (updated) {
              const li = doc.items.find((l) => l.itemId === updated.id);
              if (li) {
                li.name = updated.name;
                li.unit = updated.unit || li.unit;
                li.mrp = Number(updated.mrp || 0);
                if (!isPur) li.price = Number(updated.price || 0);
                li.warranty = updated.warranty || "";
              }
            }
            renderBody();
          });
        })
      );

      document.querySelectorAll("[data-rm-line]").forEach((btn) =>
        btn.addEventListener("click", () => {
          syncFields();
          doc.items.splice(Number(btn.dataset.rmLine), 1);
          renderBody();
        })
      );
      $("#addCustomLineBtn").addEventListener("click", () => {
        syncFields();
        doc.items.push(makeBlankLine());
        renderBody();
      });

      const insertCatalogItem = (it) => {
        if (!it) return;
        syncFields();
        const ex = doc.items.find((l) => l.itemId === it.id);
        if (ex) ex.qty = Number(ex.qty || 0) + 1;
        else if (isPur) {
          pushFilledLine({
            itemId: it.id,
            name: it.name,
            hsn: it.hsn || it.sku || "",
            qty: 1,
            unit: it.unit || "pcs",
            mrp: Number(it.mrp || 0),
            price: Number(it.purchasePrice || 0),
            sellPrice: "",
            warranty: it.warranty || "",
          });
        } else {
          let rate = Number(it.price || 0);
          if (isBill && s.enableLastPriceMemory !== false) {
            const last = DB.getLastSoldPrice(doc.customerId, doc.customerPhone, it.id, DB.getState().bills);
            if (last && last.price > 0) {
              rate = last.price;
              showToast(`Last sold price applied: ${fmtMoney(last.price)} (${last.billNo})`);
            }
          }
          if (isBill && s.warnOutOfStock !== false && Number(it.stock || 0) <= 0) {
            showToast(`⚠ Low/Zero stock: ${it.name} (Stock: ${it.stock})`);
          }
          pushFilledLine({ itemId: it.id, name: it.name, hsn: it.hsn || it.sku || "", qty: 1, unit: it.unit || "pcs", mrp: Number(it.mrp || 0), price: rate, warranty: it.warranty || "" });
        }
        renderBody();
      };

      if ($("#docNewItemBtn")) {
        $("#docNewItemBtn").addEventListener("click", () => {
          syncFields();
          openItemEditor(null, (created) => {
            if (created) {
              pushFilledLine(
                isPur
                  ? { itemId: created.id, name: created.name, hsn: created.hsn || created.sku || "", qty: 1, unit: created.unit || "pcs", mrp: Number(created.mrp || 0), price: Number(created.purchasePrice || 0), sellPrice: Number(created.price || 0) || "", warranty: created.warranty || "" }
                  : { itemId: created.id, name: created.name, hsn: created.hsn || created.sku || "", qty: 1, unit: created.unit || "pcs", mrp: Number(created.mrp || 0), price: Number(created.price || 0), warranty: created.warranty || "" }
              );
            }
            renderBody();
          });
        });
      }

      const partyInp = $("#docPartyName");
      const partyDd = $("#docPartyDropdown");
      const showPartyDd = (q) => {
        const list = isPur ? DB.getState().suppliers : DB.getState().customers;
        const needle = String(q || "").trim().toLowerCase();
        const matches = DB.sortSearchAlpha(
          (list || []).filter((p) => !needle || String(p.name || "").toLowerCase().includes(needle) || String(p.phone || "").toLowerCase().includes(needle)),
          needle,
          (p) => p.name
        );
        if (!matches.length) {
          partyDd.innerHTML = needle
            ? `<button class="picker-option" id="quickAddPartyOpt" type="button"><div><div class="picker-opt-name">+ Save "${esc(partyInp.value.trim())}" as New ${isPur ? "Supplier" : "Buyer"}</div></div></button>`
            : `<div class="picker-option"><span class="muted">No saved ${isPur ? "suppliers" : "buyers"} yet.</span></div>`;
        } else {
          partyDd.innerHTML = matches.slice(0, 8).map((p) => {
            const led = DB.computePartyLedger(p, isPur ? "supplier" : "customer", DB.getState());
            return `<button class="picker-option" data-pick-party="${esc(p.id)}" type="button">
              <div><div class="picker-opt-name">${esc(p.name)}</div><div class="picker-opt-sub">${esc(p.phone || "No phone")}${p.gstin ? " · " + esc(p.gstin) : ""}</div></div>
              <div class="picker-opt-price" style="color:${led.balanceDue > 0 ? "var(--warn)" : "var(--ok)"}">${led.balanceDue > 0 ? fmtMoney(led.balanceDue) + " due" : "Settled"}</div>
            </button>`;
          }).join("");
        }
        partyDd.classList.remove("hidden");
        const qAdd = $("#quickAddPartyOpt");
        if (qAdd) {
          qAdd.addEventListener("click", () => {
            const newP = {
              id: genId(isPur ? "sup" : "cust"),
              name: partyInp.value.trim(),
              phone: $("#docPartyPhone").value.trim(),
              gstin: "", address: "", openingBalance: 0, creditLimit: 0, photoUrl: "", note: "",
              [isPur ? "category" : "type"]: isPur ? "Wholesale" : "Retail",
            };
            DB.upsertRecord(isPur ? "suppliers" : "customers", newP, `Quick-added ${isPur ? "supplier" : "buyer"} ${newP.name}`);
            doc[isPur ? "supplierId" : "customerId"] = newP.id;
            doc[isPur ? "supplierName" : "customerName"] = newP.name;
            doc[isPur ? "supplierPhone" : "customerPhone"] = newP.phone;
            partyDd.classList.add("hidden");
            showToast(`Saved ${newP.name}!`);
          });
        }
        partyDd.querySelectorAll("[data-pick-party]").forEach((btn) =>
          btn.addEventListener("click", () => {
            const p = (isPur ? DB.getState().suppliers : DB.getState().customers).find((x) => x.id === btn.dataset.pickParty);
            if (!p) return;
            doc[isPur ? "supplierId" : "customerId"] = p.id;
            doc[isPur ? "supplierName" : "customerName"] = p.name;
            doc[isPur ? "supplierPhone" : "customerPhone"] = p.phone || "";
            doc[isPur ? "supplierAddress" : "customerAddress"] = p.address || "";
            doc[isPur ? "supplierGstin" : "customerGstin"] = p.gstin || "";
            partyInp.value = p.name;
            $("#docPartyPhone").value = p.phone || "";
            if ($("#docPartyAddr")) $("#docPartyAddr").value = p.address || "";
            partyDd.classList.add("hidden");
            if (isBill && s.enableCreditLimitWarning !== false && Number(p.creditLimit || 0) > 0) {
              const led = DB.computePartyLedger(p, "customer", DB.getState());
              if (led.balanceDue >= Number(p.creditLimit)) {
                $("#creditWarnBanner").innerHTML = `<div class="badge unpaid" style="display:block;padding:7px 10px;margin-bottom:8px">⚠ Credit limit reached! Due ${fmtMoney(led.balanceDue)} / Limit ${fmtMoney(p.creditLimit)}</div>`;
              } else $("#creditWarnBanner").innerHTML = "";
            }
          })
        );
      };
      partyInp.addEventListener("focus", () => showPartyDd(partyInp.value));
      partyInp.addEventListener("input", () => {
        const typed = partyInp.value.trim().toLowerCase();
        const curName = String((isPur ? doc.supplierName : doc.customerName) || "").trim().toLowerCase();
        if (typed !== curName) {
          doc[isPur ? "supplierId" : "customerId"] = "";
        }
        showPartyDd(partyInp.value);
      });

      const searchEl = $("#docItemSearch");
      const dd = $("#docItemDropdown");
      const showDd = (q) => {
        const rawQ = String(q || "").trim();
        const s = rawQ.toLowerCase();
        const matches = DB.sortSearchAlpha(
          DB.getState().items.filter((i) => !s || String(i.name || "").toLowerCase().includes(s) || String(i.hsn || "").toLowerCase().includes(s) || String(i.sku || "").toLowerCase().includes(s)),
          s,
          (i) => i.name
        );
        const exactMatch = s && matches.some((i) => String(i.name || "").trim().toLowerCase() === s);
        const addBtnHtml = rawQ && !exactMatch
          ? `<button class="picker-option" id="quickAddItemOpt" type="button"><div><div class="picker-opt-name" style="color:var(--accent)">+ Add "${esc(rawQ)}" as New Item</div><div class="picker-opt-sub">Creates item in catalog & inserts here</div></div></button>`
          : "";
        dd.innerHTML = (matches.length
          ? matches.slice(0, 12).map((it) => `
            <button class="picker-option" data-pick-item="${esc(it.id)}" type="button">
              <div><div class="picker-opt-name">${esc(it.name)}</div><div class="picker-opt-sub">Stock: ${it.stock} ${esc(it.unit || "pcs")} · MRP ${fmtMoney(it.mrp)}${isPur && it.purchasePrice ? ` · Cost ${fmtMoney(it.purchasePrice)}` : ""}</div></div>
              <div class="picker-opt-price">${fmtMoney(it.price)}</div>
            </button>`).join("")
          : `<div class="picker-option"><span class="muted">No items matched.</span></div>`) + addBtnHtml;
        dd.classList.remove("hidden");
        const qAddItem = $("#quickAddItemOpt");
        if (qAddItem) {
          qAddItem.addEventListener("click", () => {
            syncFields();
            const newItem = {
              id: genId("item"),
              name: rawQ,
              hsn: "",
              sku: "",
              category: "General",
              unit: "pcs",
              mrp: 0,
              price: 0,
              purchasePrice: 0,
              stock: 0,
              lowStock: Number((DB.getState().settings && DB.getState().settings.defaultLowStock) || 5),
              warranty: "",
            };
            DB.upsertRecord("items", newItem, `Quick-added item ${newItem.name}`);
            pushFilledLine(
              isPur
                ? { itemId: newItem.id, name: newItem.name, qty: 1, unit: "pcs", mrp: 0, price: 0, sellPrice: "", warranty: "" }
                : { itemId: newItem.id, name: newItem.name, qty: 1, unit: "pcs", mrp: 0, price: 0, warranty: "" }
            );
            showToast(`Added "${newItem.name}" to catalog!`);
            renderBody();
          });
        }
        dd.querySelectorAll("[data-pick-item]").forEach((opt) =>
          opt.addEventListener("click", () => {
            const it = DB.getState().items.find((x) => x.id === opt.dataset.pickItem);
            insertCatalogItem(it);
          })
        );
      };
      searchEl.addEventListener("focus", () => showDd(searchEl.value));
      searchEl.addEventListener("input", () => showDd(searchEl.value));
      searchEl.addEventListener("keydown", (e) => { if (e.key === "Escape") dd.classList.add("hidden"); });
      if (window._popyDocDdHandler) document.removeEventListener("click", window._popyDocDdHandler);
      window._popyDocDdHandler = (e) => {
        if (dd && !dd.contains(e.target) && e.target !== searchEl) dd.classList.add("hidden");
        if (partyDd && !partyDd.contains(e.target) && e.target !== partyInp) partyDd.classList.add("hidden");
      };
      document.addEventListener("click", window._popyDocDdHandler);

      let docSaving = false;
      $("#saveDocBtn").addEventListener("click", () => {
        if (docSaving) return;
        syncFields();
        if (!doc.date) doc.date = todayStr();
        doc.items = doc.items.filter((l) => !isBlankLine(l));
        if (!doc.items.length && !(isPur && doc.manualTotal > 0)) {
          return showToast(isPur ? "Add an item OR enter Quick Bill Total." : "Add at least one item.");
        }
        docSaving = true;
        $("#saveDocBtn").disabled = true;
        doc.items = doc.items.map((l) => ({
          ...l,
          warrantyUntil: l.warranty ? DB.computeWarrantyUntil(doc.date, l.warranty) : "",
        }));
        let nt = computeDocTotals(doc.items, doc.discountType, doc.discountValue, doc.taxEnabled, doc.gstRate, doc.paidAmount, doc.taxMode);
        if (isPur && !doc.items.length && doc.manualTotal > 0) {
          const total = Math.round(doc.manualTotal * 100) / 100;
          const paid = Math.max(0, Number(doc.paidAmount || 0));
          nt = { ...nt, subtotal: total, total, paidAmount: paid, balanceDue: Math.max(0, Math.round((total - paid) * 100) / 100) };
        }
        const saved = { ...doc, ...nt, paidAmount: isEst ? 0 : nt.paidAmount, balanceDue: isEst ? 0 : nt.balanceDue };
        // Auto-create Buyer for unlinked credit bills so zero Udhar ever hides from Buyers tab!
        if (isBill && !saved.customerId && saved.balanceDue > 0 && saved.customerName) {
          const matchPh = normalizePhoneKey(saved.customerPhone);
          const matchNm = String(saved.customerName || "").trim().toLowerCase();
          const foundCust = (DB.getState().customers || []).find((c) => {
            if (matchPh && normalizePhoneKey(c.phone) === matchPh) return true;
            if (!matchPh && matchNm && String(c.name || "").trim().toLowerCase() === matchNm) return true;
            return false;
          });
          if (foundCust) {
            saved.customerId = foundCust.id;
          } else {
            const autoCust = {
              id: genId("cust"),
              name: saved.customerName,
              phone: saved.customerPhone || "",
              address: saved.customerAddress || "",
              gstin: saved.customerGstin || "",
              type: "Retail",
              openingBalance: 0,
              creditLimit: 0,
              photoUrl: "",
              note: "Auto-created from credit bill " + saved.billNo,
            };
            DB.upsertRecord("customers", autoCust, `Auto-added buyer ${autoCust.name}`);
            saved.customerId = autoCust.id;
          }
        }
        // Auto-sync newly typed phone/address back onto linked Buyer or Supplier profile!
        const partyCol = isPur ? "suppliers" : "customers";
        const linkedId = isPur ? saved.supplierId : saved.customerId;
        if (linkedId) {
          const existingP = (DB.getState()[partyCol] || []).find((x) => x.id === linkedId);
          if (existingP) {
            const newPh = isPur ? saved.supplierPhone : saved.customerPhone;
            const newAd = isPur ? saved.supplierAddress : saved.customerAddress;
            if (newPh !== existingP.phone || newAd !== existingP.address) {
              DB.upsertRecord(partyCol, { ...existingP, phone: newPh, address: newAd });
            }
          }
        }
        if (isBill && Number(saved.commissionValue || 0) > 0) {
          saved.commissionAmount = saved.commissionType === "percent"
            ? Math.round((saved.total * Number(saved.commissionValue)) / 100 * 100) / 100
            : Number(saved.commissionValue);
        } else {
          saved.commissionAmount = 0;
        }

        let stockUpdate = null;
        if (isBill) stockUpdate = DB.applyStockDeltas(DB.getState().items, DB.computeStockDeltas(existingDoc || null, saved));
        if (isPur) {
          stockUpdate = DB.applyStockDeltas(DB.getState().items, DB.computePurchaseStockDeltas(existingDoc || null, saved));
          const syncBack = $("#docSyncItems") ? $("#docSyncItems").checked : false;
          if (syncBack && saved.items.length) {
            const nextItems = stockUpdate.items.slice();
            const changed = stockUpdate.changedItems.slice();
            const stamp = new Date().toISOString();
            saved.items.forEach((line) => {
              if (!line || !line.name) return;
              if (line.itemId) {
                const idx = nextItems.findIndex((x) => x.id === line.itemId);
                if (idx >= 0) {
                  const prev = nextItems[idx];
                  const explicitSell = line.sellPrice !== undefined && line.sellPrice !== "" && Number(line.sellPrice) > 0;
                  const upd = {
                    ...prev,
                    unit: line.unit || prev.unit || "pcs",
                    mrp: Number(line.mrp || prev.mrp || 0),
                    purchasePrice: Number(line.price || prev.purchasePrice || 0),
                    price: explicitSell ? Number(line.sellPrice) : Number(prev.price || 0),
                    warranty: line.warranty !== undefined ? line.warranty : prev.warranty || "",
                    updatedAt: stamp,
                  };
                  nextItems[idx] = upd;
                  const cIdx = changed.findIndex((c) => c.id === upd.id);
                  if (cIdx >= 0) changed[cIdx] = upd;
                  else changed.push(upd);
                }
              } else {
                const explicitSell = line.sellPrice !== undefined && line.sellPrice !== "" && Number(line.sellPrice) > 0;
                const newItem = {
                  id: genId("item"),
                  name: line.name,
                  sku: "",
                  category: "General",
                  unit: line.unit || "pcs",
                  mrp: Number(line.mrp || 0),
                  purchasePrice: Number(line.price || 0),
                  price: explicitSell ? Number(line.sellPrice) : Number(line.mrp || line.price || 0),
                  stock: Number(line.qty || 0),
                  lowStock: Number((DB.getState().settings && DB.getState().settings.defaultLowStock) || 5),
                  warranty: line.warranty || "",
                  updatedAt: stamp,
                };
                line.itemId = newItem.id;
                nextItems.unshift(newItem);
                changed.push(newItem);
              }
            });
            stockUpdate = { items: nextItems, changedItems: changed };
          }
        }

        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        // Cap stored cashPaid & upiPaid so returning change never inflates Cash/UPI reports!
        if (!isEst && nt.changeDue > 0) {
          saved.tenderedCash = Number(doc.cashPaid || 0);
          saved.upiPaid = Math.min(Number(saved.upiPaid || 0), saved.paidAmount);
          saved.cashPaid = Math.max(0, Math.round((saved.paidAmount - saved.upiPaid) * 100) / 100);
        }
        DB.upsertRecord(col, saved, `${existingDoc ? "Edited" : "Created"} ${saved[noField]} (${fmtMoney(saved.total)} · Paid ${fmtMoney(saved.paidAmount)})`, stockUpdate);
        render();
        if (!isPur) {
          openModal(
            `${isBill ? "Bill" : "Estimate"} Saved — ${saved[noField]}`,
            `<div class="card" style="text-align:center;background:var(--bg);margin-bottom:12px">
               <div style="font-size:13px;color:var(--muted)">${esc(saved.customerName || "Walk-in")} · ${esc(saved.date)}</div>
               <div style="font-size:28px;font-weight:900;color:var(--ok);margin:6px 0">${fmtMoney(saved.total)}</div>
               ${!isEst ? `<div class="muted">Paid: ${fmtMoney(saved.paidAmount)} (${esc(saved.paymentMethod)})${saved.balanceDue > 0 ? ` · Due: <b>${fmtMoney(saved.balanceDue)}</b>` : ""}</div>` : ""}
             </div>
             <div class="row-2" style="margin-bottom:8px">
               <button id="psWaBtn" class="btn btn-ok" type="button">WhatsApp</button>
               <button id="psPngBtn" class="btn btn-primary" type="button">HD Receipt PNG</button>
             </div>
             <div class="row-2" style="margin-bottom:8px">
               <button id="psPrintBtn" class="btn btn-navy" type="button">A4 Print</button>
               <button id="psNextBtn" class="btn btn-secondary" type="button">+ Next ${isBill ? "Bill" : "Estimate"}</button>
             </div>
             <button id="psDoneBtn" class="btn btn-secondary" style="width:100%" type="button">Done</button>`
          );
          $("#psWaBtn").addEventListener("click", () => openWhatsAppComposer(saved, isEst));
          $("#psPngBtn").addEventListener("click", () => openCompactReceiptModal(saved, isEst));
          $("#psPrintBtn").addEventListener("click", () => printA4(saved, isEst));
          $("#psNextBtn").addEventListener("click", () => openDocEditor(type));
          $("#psDoneBtn").addEventListener("click", closeModal);
        } else {
          closeModal();
          showToast("Purchase, stock & payment saved!");
        }
      });
    };

    renderBody();
  }

  // ---------- Item Editor with Photo & Warranty ----------
  function openItemEditor(existing, onSaved) {
    const it = existing ? { ...existing } : { id: genId("item"), name: "", sku: "", category: "General", unit: "pcs", mrp: 0, price: 0, stock: 0, lowStock: 5, gstRate: 18, warranty: "", photoUrl: "" };
    const draw = () => {
      openModal(
        existing ? "Edit Item" : "Add Item",
        `
          <div class="photo-bar" style="flex-direction:column;align-items:stretch">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <div style="font-size:12px;font-weight:700">Item Photos (Google Drive · Multiple allowed)</div>
              <div style="display:flex;gap:6px">
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">🖼 Gallery / Files<input id="itPhotoInput" type="file" accept="image/*" multiple hidden /></label>
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">📷 Camera<input id="itCamInput" type="file" accept="image/*" capture="environment" hidden /></label>
              </div>
            </div>
            <div class="photo-strip">
              ${DB.normalizePhotos(it).map((u, idx) => `<div class="photo-chip"><img src="${esc(u)}" data-it-zoom="${esc(u)}" alt="Item"/><button class="photo-rm" data-it-rm-photo="${idx}" type="button">✕</button></div>`).join("")}
            </div>
          </div>
          <div class="field"><label>Item Name</label><input id="itName" class="input" value="${esc(it.name)}" /></div>
          <div class="row-2">
            <div class="field"><label>HSN Code</label><input id="itHsn" class="input" placeholder="e.g. 8544, 8536, 9405" value="${esc(it.hsn || it.sku || "")}" /></div>
            <div class="field"><label>Category</label><input id="itCat" class="input" value="${esc(it.category)}" /></div>
          </div>
          <div class="row-3">
            <div class="field"><label>Unit</label><input id="itUnit" class="input" value="${esc(it.unit)}" /></div>
            <div class="field"><label>MRP (₹)</label><input id="itMrp" class="input" type="number" value="${it.mrp}" /></div>
            <div class="field"><label>Price (₹)</label><input id="itPrice" class="input" type="number" value="${it.price}" /></div>
          </div>
          <div class="row-2">
            <div class="field"><label>Cost / Purchase Price (₹)</label><input id="itCost" class="input" type="number" min="0" step="any" value="${Number(it.purchasePrice) || 0}" /></div>
            <div class="field"><label>Warranty</label><input id="itWar" class="input" placeholder="e.g. 1y, 6m" value="${esc(it.warranty || "")}" />
              <div class="chips" style="margin:4px 0 0;padding:0;gap:4px">
                ${[["", "None"], ["6m", "6m"], ["1y", "1y"], ["2y", "2y"], ["5y", "5y"]].map(([v, l]) => `<button class="chip" data-it-war-chip="${v}" type="button" style="min-height:24px;padding:0 7px;font-size:11px">${l}</button>`).join("")}
              </div>
            </div>
          </div>
          <div class="row-2">
            <div class="field"><label>Stock</label><input id="itStock" class="input" type="number" step="any" value="${Number(it.stock) || 0}" /></div>
            <div class="field"><label>Low Alert</label><input id="itLow" class="input" type="number" min="0" value="${Number(it.lowStock) || 0}" /></div>
          </div>
          <div class="row-3">
            <div class="field"><label>Cut Unit (opt.)</label><input id="itSubUnit" class="input" placeholder="e.g. m, pcs" value="${esc(it.subUnit || "")}" /></div>
            <div class="field"><label>Pack Size</label><input id="itPackSize" class="input" type="number" step="any" min="0" placeholder="e.g. 90" value="${it.packSize || ""}" /></div>
            <div class="field"><label>Cut Rate (₹)</label><input id="itSubPrice" class="input" type="number" step="any" min="0" placeholder="Rate/m" value="${it.subPrice || ""}" /></div>
          </div>
          <div class="row-2">
            <button id="saveItemBtn" class="btn btn-primary" type="button">Save Item</button>
            ${!existing ? `<button id="saveItemAnotherBtn" class="btn btn-secondary" type="button">Save & Add Another</button>` : ""}
          </div>
        `
      );
      const handleItFiles = async (fileList) => {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        it.photoUrls = DB.normalizePhotos(it);
        for (const file of files) {
          showToast(`Uploading ${file.name}…`);
          const res = await DB.uploadPhoto(file, "Items", `${it.hsn || it.sku || it.id}-${Date.now()}.jpg`);
          if (res.ok) {
            it.photoUrls.push(res.photoUrl);
            it.photoUrl = it.photoUrls[0];
          } else showToast(res.error || "Upload failed");
        }
        draw();
      };
      $("#itPhotoInput").addEventListener("change", (e) => handleItFiles(e.target.files));
      $("#itCamInput").addEventListener("change", (e) => handleItFiles(e.target.files));
      document.querySelectorAll("[data-it-rm-photo]").forEach((btn) =>
        btn.addEventListener("click", () => {
          it.photoUrls = DB.normalizePhotos(it);
          it.photoUrls.splice(Number(btn.dataset.itRmPhoto), 1);
          it.photoUrl = it.photoUrls[0] || "";
          draw();
        })
      );
      document.querySelectorAll("[data-it-zoom]").forEach((img) =>
        img.addEventListener("click", () => openPhotoZoom(img.dataset.itZoom, it.name))
      );
      document.querySelectorAll("[data-it-war-chip]").forEach((btn) =>
        btn.addEventListener("click", () => { $("#itWar").value = btn.dataset.itWarChip; })
      );
      const saveCurrentItem = (keepOpen) => {
        const name = $("#itName").value.trim();
        if (!name) return showToast("Item name required.");
        const savedRec = {
          ...it,
          name,
          hsn: $("#itHsn").value.trim(),
          sku: it.sku || "",
          category: $("#itCat").value.trim() || "General",
          unit: $("#itUnit").value.trim() || "pcs",
          mrp: posNum($("#itMrp").value),
          purchasePrice: posNum($("#itCost") ? $("#itCost").value : it.purchasePrice),
          price: posNum($("#itPrice").value),
          stock: Number($("#itStock").value || 0),
          lowStock: posNum($("#itLow").value),
          warranty: $("#itWar").value.trim(),
          subUnit: $("#itSubUnit") ? $("#itSubUnit").value.trim() : "",
          packSize: $("#itPackSize") ? posNum($("#itPackSize").value) : 0,
          subPrice: $("#itSubPrice") ? posNum($("#itSubPrice").value) : 0,
        };
        DB.upsertRecord("items", savedRec, `${existing ? "Updated" : "Added"} item ${name}`);
        showToast("Item saved!");
        if (keepOpen) openItemEditor(null);
        else if (typeof onSaved === "function") onSaved(savedRec);
        else closeModal();
      };
      $("#saveItemBtn").addEventListener("click", () => saveCurrentItem(false));
      if ($("#saveItemAnotherBtn")) $("#saveItemAnotherBtn").addEventListener("click", () => saveCurrentItem(true));
    };
    draw();
  }

  // ---------- Expense Editor (with Categories, Notes & Receipt Photo) ----------
  function openExpenseEditor(existing) {
    const exp = existing ? { ...existing } : { id: genId("exp"), date: todayStr(), category: "Shop Expense", title: "", amount: 0, paymentMethod: "Cash", note: "", photoUrl: "", photoUrls: [] };
    const drawExp = () => {
      openModal(
        existing ? "Edit Expense" : "Add Expense",
        `
          <div class="row-2">
            <div class="field"><label>Date</label><input id="expDate" class="input" type="date" value="${esc(exp.date)}" /></div>
            <div class="field"><label>Amount (₹)</label><input id="expAmt" class="input" type="number" step="any" value="${Number(exp.amount) || 0}" /></div>
          </div>
          <div class="field"><label>Title</label><input id="expTitle" class="input" value="${esc(exp.title)}" placeholder="e.g. Tea, Auto, Electricity bill" /></div>
          <div class="chips" style="margin:-4px 0 8px;padding:0;gap:5px">
            ${["Tea & Snacks", "Transport", "Rent / EB", "Salary", "Misc"].map((c) => `<button class="chip" data-exp-cat-chip="${c}" type="button" style="min-height:26px;font-size:11.5px;padding:0 9px">${c}</button>`).join("")}
          </div>
          <div class="row-2">
            <div class="field"><label>Category</label><input id="expCat" class="input" value="${esc(exp.category)}" /></div>
            <div class="field"><label>Method</label><select id="expMethod" class="select"><option value="Cash" ${exp.paymentMethod === "Cash" ? "selected" : ""}>Cash</option><option value="UPI" ${exp.paymentMethod === "UPI" ? "selected" : ""}>UPI</option><option value="Bank" ${exp.paymentMethod === "Bank" ? "selected" : ""}>Bank</option></select></div>
          </div>
          <div class="field"><label>Notes (optional)</label><textarea id="expNote" class="textarea" placeholder="Extra details, bill ref, etc.">${esc(exp.note || "")}</textarea></div>
          <div class="photo-bar" style="flex-direction:column;align-items:stretch;margin-bottom:10px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <div style="font-size:12px;font-weight:700">Receipt Photo (optional)</div>
              <div style="display:flex;gap:6px">
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">🖼 Gallery<input id="expPhotoInput" type="file" accept="image/*" hidden /></label>
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">📷 Camera<input id="expCamInput" type="file" accept="image/*" capture="environment" hidden /></label>
              </div>
            </div>
            ${exp.photoUrl ? `<div class="photo-strip"><div class="photo-chip"><img src="${esc(exp.photoUrl)}" alt="Receipt"/><button class="photo-rm" id="expRmPhoto" type="button">✕</button></div></div>` : ""}
          </div>
          <button id="saveExpBtn" class="btn btn-primary" style="width:100%" type="button">Save Expense</button>
        `
      );
      document.querySelectorAll("[data-exp-cat-chip]").forEach((btn) =>
        btn.addEventListener("click", () => { $("#expCat").value = btn.dataset.expCatChip; })
      );
      const syncExp = () => {
        exp.date = $("#expDate").value || todayStr();
        exp.amount = posNum($("#expAmt").value);
        exp.title = $("#expTitle").value.trim();
        exp.category = $("#expCat").value.trim() || "General";
        exp.paymentMethod = $("#expMethod").value;
        exp.note = $("#expNote").value.trim();
      };
      const upExpPhoto = async (file) => {
        if (!file) return;
        syncExp();
        showToast("Uploading receipt…");
        const res = await DB.uploadPhoto(file, "Expenses", `${exp.id}-${Date.now()}.jpg`);
        if (res.ok) { exp.photoUrl = res.photoUrl; exp.photoUrls = [res.photoUrl]; drawExp(); }
        else showToast(res.error || "Upload failed");
      };
      if ($("#expPhotoInput")) $("#expPhotoInput").addEventListener("change", (e) => upExpPhoto(e.target.files[0]));
      if ($("#expCamInput")) $("#expCamInput").addEventListener("change", (e) => upExpPhoto(e.target.files[0]));
      if ($("#expRmPhoto")) $("#expRmPhoto").addEventListener("click", () => { syncExp(); exp.photoUrl = ""; exp.photoUrls = []; drawExp(); });
      $("#saveExpBtn").addEventListener("click", () => {
        syncExp();
        if (!exp.title || exp.amount <= 0) return showToast("Enter title & positive amount.");
        DB.upsertRecord("expenses", { ...exp }, `Expense: ${exp.title} (${fmtMoney(exp.amount)})`);
        closeModal();
        showToast("Expense saved!");
      });
    };
    drawExp();
  }

  // ---------- Ledger Payment Allocation ----------
  function openLedgerPaymentModal(group, kind) {
    openModal(
      `Record ${kind === "customer" ? "Udhar" : "Supplier"} Payment — ${group.name}`,
      `
        <p class="muted" style="margin-top:0">Total Pending: <b style="color:var(--warn)">${fmtMoney(group.due)}</b> across ${group.docs.length} bill(s). Payment allocates oldest-first automatically.</p>
        <div class="row-2">
          <div class="field"><label>Amount Paid (₹)</label><input id="ledPayAmt" class="input" type="number" value="${group.due}" /></div>
          <div class="field"><label>Method</label><select id="ledPayMethod" class="select"><option value="Cash">Cash</option><option value="UPI">UPI</option></select></div>
        </div>
        <button id="ledPaySaveBtn" class="btn btn-primary" style="width:100%" type="button">Apply Payment</button>
      `
    );
    $("#ledPaySaveBtn").addEventListener("click", () => {
      let rem = Math.max(0, Number($("#ledPayAmt").value || 0));
      if (rem <= 0) return showToast("Enter amount > 0");
      const method = $("#ledPayMethod").value;
      const col = kind === "customer" ? "bills" : "purchases";
      const sorted = group.docs.slice().sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
      const updated = [];
      for (const d of sorted) {
        if (rem <= 0) break;
        const take = Math.min(rem, Number(d.balanceDue || 0));
        if (take <= 0) continue;
        rem = Math.round((rem - take) * 100) / 100;
        updated.push({
          ...d,
          paidAmount: Math.round((Number(d.paidAmount || 0) + take) * 100) / 100,
          balanceDue: Math.round((Number(d.balanceDue || 0) - take) * 100) / 100,
          paymentMethod: method,
        });
      }
      if (updated.length) {
        DB.batchUpsertRecords(col, updated, `Ledger payment for ${group.name} (${method})`);
        closeModal();
        showToast("Payment allocated & synced!");
      }
    });
  }

  // ---------- 3x HD Retina Compact Vertical Receipt PNG (WhatsApp Ready) ----------
  function openCompactReceiptModal(doc, isEstimate) {
    const s = DB.getState().settings || {};
    const docNo = isEstimate ? doc.estimateNo : doc.billNo;
    let hidePrices = Boolean(isEstimate && doc.hidePrices);

    const loadLogo = () => new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = "logo.png";
    });

    const renderReceipt = async () => {
      const logoImg = await loadLogo();
      const scale = 3; // 3x HD Retina = 1260px wide crisp PNG!
      const width = 420;
      const items = doc.items || [];
      const savings = hidePrices ? 0 : items.reduce((sum, l) => {
        const diff = Number(l.mrp || 0) - Number(l.price || 0);
        return sum + (diff > 0 ? diff * Number(l.qty || 0) : 0);
      }, 0);

      let height = 250 + items.length * 46;
      if (doc.discountAmount > 0 && !hidePrices) height += 22;
      if (doc.taxEnabled && !hidePrices) height += 42;
      if (savings > 0) height += 28;
      if (!isEstimate) height += 46;
      height += 86; // amount in words + footer
      if (doc.note) height += 46;

      const canvas = document.createElement("canvas");
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext("2d");
      ctx.scale(scale, scale);

      // Clean white background
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);

      // Classy Minimal White Executive Header (zero heavy dark ink blocks!)
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, 96);
      ctx.fillStyle = "#08305a";
      ctx.fillRect(16, 94, width - 32, 2);
      ctx.fillStyle = "#f2650d";
      ctx.fillRect(16, 94, 62, 2.5);

      if (logoImg) {
        ctx.drawImage(logoImg, 16, 16, 62, 62);
      }

      const textX = logoImg ? 90 : 18;
      ctx.textAlign = "left";
      ctx.fillStyle = "#08305a";
      ctx.font = "800 18px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.fillText(s.businessName || "POPY ELECTRICALS", textX, 38);
      ctx.font = "500 10.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.fillStyle = "#475569";
      ctx.fillText(String(s.address || "").slice(0, 46), textX, 55);
      ctx.fillText("Ph: " + (s.phones || []).join(" / "), textX, 70);
      if (s.gstin || s.businessEmail) {
        ctx.font = "600 10px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.fillStyle = "#64748b";
        ctx.fillText([s.gstin ? "GSTIN: " + s.gstin : "", s.businessEmail || ""].filter(Boolean).join(" · ").slice(0, 48), textX, 84);
      }

      // Doc Meta Strip (clean airy white)
      let y = 118;
      ctx.textAlign = "left";
      ctx.fillStyle = "#0f172a";
      ctx.font = "800 12.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.fillText(`${isEstimate ? "ESTIMATE" : doc.taxEnabled ? "TAX INVOICE" : "CASH BILL"}: ${docNo}`, 16, y);
      ctx.textAlign = "right";
      ctx.fillStyle = "#475569";
      ctx.font = "600 11.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.fillText(doc.date || "", width - 16, y);

      y += 18;
      ctx.textAlign = "left";
      ctx.fillStyle = "#334155";
      ctx.font = "600 11.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.fillText(`To: ${doc.customerName || "Walk-in"}${doc.customerPhone ? " (" + doc.customerPhone + ")" : ""}`, 16, y);

      // Minimal Table Header
      y += 22;
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(14, y - 14, width - 28, 24);
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.strokeRect(14, y - 14, width - 28, 24);
      ctx.fillStyle = "#08305a";
      ctx.font = "700 10.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("ITEM DESCRIPTION", 22, y + 2);
      ctx.textAlign = "right";
      ctx.fillText(hidePrices ? "QTY" : "AMOUNT", width - 22, y + 2);
      y += 16;

      // Item Rows (Zebra-striped)
      items.forEach((l, idx) => {
        if (idx % 2 === 1) {
          ctx.fillStyle = "#f8fafc";
          ctx.fillRect(14, y - 6, width - 28, 42);
        }
        ctx.textAlign = "left";
        ctx.fillStyle = "#0f172a";
        ctx.font = "700 12.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.fillText(`${idx + 1}. ${String(l.name || "").slice(0, 32)}`, 22, y + 10);

        ctx.textAlign = "right";
        if (hidePrices) {
          ctx.font = "700 12.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
          ctx.fillStyle = "#08305a";
          ctx.fillText(`${l.qty} ${l.unit || "pcs"}`, width - 22, y + 10);
        } else {
          ctx.font = "800 12.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
          ctx.fillStyle = "#0f172a";
          ctx.fillText(fmtMoney(l.qty * l.price), width - 22, y + 10);
          ctx.textAlign = "left";
          ctx.font = "500 10.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
          ctx.fillStyle = "#64748b";
          const mrpTxt = Number(l.mrp || 0) > Number(l.price || 0) ? ` (MRP ${fmtMoney(l.mrp)})` : "";
          const warTxt = l.warranty ? ` · War: ${l.warranty}` : "";
          ctx.fillText(`   ${l.qty} ${l.unit || "pcs"} × ${fmtMoney(l.price)}${mrpTxt}${warTxt}`, 22, y + 26);
        }
        y += 42;
      });

      // Divider & Totals
      y += 4;
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(14, y); ctx.lineTo(width - 14, y); ctx.stroke();
      y += 18;

      if (!hidePrices && Number(doc.discountAmount || 0) > 0) {
        ctx.font = "600 12px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.fillStyle = "#475569"; ctx.textAlign = "left"; ctx.fillText("Discount", 20, y);
        ctx.textAlign = "right"; ctx.fillText("-" + fmtMoney(doc.discountAmount), width - 20, y);
        y += 18;
      }
      if (!isEstimate && !hidePrices && doc.taxEnabled) {
        const modeLbl = doc.taxMode === "inclusive" ? " (Incl. GST)" : " (Excl. GST)";
        ctx.font = "600 12px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.fillStyle = "#475569";
        ctx.textAlign = "left"; ctx.fillText(`CGST (${doc.gstRate / 2}%)${modeLbl}`, 20, y);
        ctx.textAlign = "right"; ctx.fillText(fmtMoney(doc.cgst), width - 20, y); y += 17;
        ctx.textAlign = "left"; ctx.fillText(`SGST (${doc.gstRate / 2}%)${modeLbl}`, 20, y);
        ctx.textAlign = "right"; ctx.fillText(fmtMoney(doc.sgst), width - 20, y); y += 19;
      }

      // Clean Minimal Grand Total Line
      ctx.strokeStyle = "#08305a";
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(16, y); ctx.lineTo(width - 16, y); ctx.stroke();
      ctx.fillStyle = "#08305a";
      ctx.font = "800 16.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.textAlign = "left"; ctx.fillText("TOTAL", 20, y + 22);
      ctx.textAlign = "right"; ctx.fillText(fmtMoney(doc.total), width - 20, y + 22);
      ctx.beginPath(); ctx.moveTo(16, y + 30); ctx.lineTo(width - 16, y + 30); ctx.stroke();
      y += 42;

      // Savings Badge
      if (savings > 0) {
        ctx.fillStyle = "#dcfce7";
        ctx.fillStyle = "#dcfce7"; drawRoundRect(ctx, 14, y - 4, width - 28, 22, 5); ctx.fill();
        ctx.fillStyle = "#166534";
        ctx.font = "700 11px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`🎉 You Saved ${fmtMoney(savings)} on MRP!`, width / 2, y + 11);
        y += 28;
      }

      if (!isEstimate) {
        ctx.font = "600 12.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.fillStyle = "#0f172a"; ctx.textAlign = "left";
        ctx.fillText(`Paid (${doc.paymentMethod || "Unpaid"})`, 20, y + 6);
        ctx.textAlign = "right"; ctx.fillText(fmtMoney(doc.paidAmount), width - 20, y + 6); y += 19;
        ctx.font = "800 12.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.fillStyle = Number(doc.balanceDue || 0) > 0 ? "#c2410c" : "#15803d";
        ctx.textAlign = "left"; ctx.fillText("Balance Due", 20, y + 6);
        ctx.textAlign = "right"; ctx.fillText(fmtMoney(doc.balanceDue), width - 20, y + 6); y += 22;
      }

      // Amount in Words
      ctx.font = "italic 600 10.5px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.fillStyle = "#475569"; ctx.textAlign = "left";
      ctx.fillText(DB.numberToIndianWords(doc.total).slice(0, 62), 20, y + 8);
      y += 22;

      if (doc.note) {
        ctx.font = "500 11px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.fillStyle = "#334155"; ctx.textAlign = "center";
        ctx.fillText(String(doc.note).slice(0, 58), width / 2, y + 10);
        y += 24;
      }

      // Minimal Footer Rule
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(16, height - 30); ctx.lineTo(width - 16, height - 30); ctx.stroke();
      ctx.fillStyle = "#64748b";
      ctx.font = "600 10px system-ui, -apple-system, 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(isEstimate ? (s.estimateRegards || "Thank you for inquiring!").slice(0, 62) : (s.billRegards || "Thank you for shopping!").slice(0, 62), width / 2, height - 13);

      const dataUrl = canvas.toDataURL("image/png");
      openModal(
        `HD Receipt — ${docNo}`,
        `${isEstimate ? `<div class="switch-row" style="margin-bottom:10px">
            <div><div style="font-weight:700;font-size:13px">Hide Unit Prices</div><div class="muted">Name, Qty & Grand Total only</div></div>
            <input id="recHideToggle" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${hidePrices ? "checked" : ""}/>
          </div>` : ""}
         <img src="${dataUrl}" alt="HD Receipt" style="width:100%;max-width:360px;display:block;margin:0 auto 12px;border-radius:10px;border:1px solid var(--border)"/>
         <div class="row-2">
           <button id="dlReceiptBtn" class="btn btn-secondary" type="button">Download HD PNG</button>
           <button id="shareReceiptBtn" class="btn btn-ok" type="button">Share to WhatsApp</button>
         </div>`
      );
      if ($("#recHideToggle")) {
        $("#recHideToggle").addEventListener("change", (e) => {
          hidePrices = e.target.checked;
          renderReceipt();
        });
      }
      $("#dlReceiptBtn").addEventListener("click", () => {
        const a = document.createElement("a"); a.href = dataUrl; a.download = `${docNo}-HD.png`; a.click();
      });
      $("#shareReceiptBtn").addEventListener("click", async () => {
        try {
          const blob = await (await fetch(dataUrl)).blob();
          const file = new File([blob], `${docNo}-HD.png`, { type: "image/png" });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: docNo });
          } else {
            showToast("Downloaded HD PNG — attach it in WhatsApp.");
            const a = document.createElement("a"); a.href = dataUrl; a.download = `${docNo}-HD.png`; a.click();
          }
        } catch (e) {
          showToast("Downloaded HD PNG — attach it in WhatsApp.");
          const a = document.createElement("a"); a.href = dataUrl; a.download = `${docNo}-HD.png`; a.click();
        }
      });
    };

    renderReceipt();
  }

  // ---------- WhatsApp Composer ----------
  function openWhatsAppComposer(doc, isEstimate) {
    const s = DB.getState().settings || {};
    const docNo = isEstimate ? doc.estimateNo : doc.billNo;
    const phonesLine = (s.phones || []).join(" / ");
    const build = (kind) => {
      if (kind === "upi") {
        if (!s.upiId) return showToast("Set UPI ID in Settings first!"), null;
        const amt = isEstimate ? doc.total : doc.balanceDue > 0 ? doc.balanceDue : doc.total;
        return `*${s.businessName}*\nPayment Request: *${docNo}*\nAmount: *${fmtMoney(amt)}*\nUPI ID: ${s.upiId}\nupi://pay?pa=${encodeURIComponent(s.upiId)}&pn=${encodeURIComponent(s.upiName || s.businessName)}&am=${Number(amt).toFixed(2)}&cu=INR&tn=${encodeURIComponent(docNo)}\n\nPlease reply with screenshot after payment.`;
      }
      if (kind === "review") {
        if (!s.googleReviewUrl) return showToast("Set Google Review link in Settings first!"), null;
        return `Thank you for choosing *${s.businessName}*! ⚡\nRate us on Google: ${s.googleReviewUrl}\n${phonesLine}`;
      }
      if (kind === "receipt") {
        return `*PAYMENT RECEIPT — ${s.businessName}*\nBill: *${docNo}*\nPaid: *${fmtMoney(doc.paidAmount)}* (${doc.paymentMethod})\nBalance Due: *${fmtMoney(doc.balanceDue)}*\n${s.receiptRegards || doc.note || ""}`;
      }
      const lines = (doc.items || []).map((l) =>
        isEstimate && doc.hidePrices
          ? `• ${l.name} — Qty: ${l.qty} ${l.unit || "pcs"}`
          : `• ${l.name} x${l.qty} @${fmtMoney(l.price)}${l.warranty ? ` [${l.warranty}]` : ""}`
      ).join("\n");
      const docRegards = doc.note || (isEstimate ? s.estimateRegards : s.billRegards) || s.defaultNote || "";
      const taxLbl = !isEstimate && doc.taxEnabled ? `\nGST (${doc.gstRate}% ${doc.taxMode === "inclusive" ? "Incl. GST" : "Excl. GST"}): ${fmtMoney(Number(doc.cgst || 0) + Number(doc.sgst || 0))}` : "";
      return `*${isEstimate ? "ESTIMATE" : "INVOICE"} — ${s.businessName}*\n#${docNo} · ${doc.date}\nCustomer: ${doc.customerName || "Walk-in"}\n${lines}${taxLbl}\n*Total: ${fmtMoney(doc.total)}*${!isEstimate ? `\nPaid: ${fmtMoney(doc.paidAmount)}\nBalance: *${fmtMoney(doc.balanceDue)}*` : ""}\n${docRegards}\nPh: ${phonesLine}`;
    };
    const waPhone = normalizePhoneForWa(doc.customerPhone);
    openModal(
      `WhatsApp — ${docNo}`,
      `<div class="chips">
         <button class="chip active" data-wa-tpl="summary" type="button">Summary</button>
         ${!isEstimate ? `<button class="chip" data-wa-tpl="receipt" type="button">Receipt</button>` : ""}
         <button class="chip" data-wa-tpl="upi" type="button">UPI Link</button>
         <button class="chip" data-wa-tpl="review" type="button">Review</button>
       </div>
       <textarea id="waMsgText" class="textarea" style="min-height:180px">${esc(build("summary"))}</textarea>
       ${waPhone
         ? `<div class="row-2" style="margin-top:10px">
              <button id="waDirectBtn" class="btn btn-ok" type="button">Send Direct</button>
              <button id="waChooseBtn" class="btn btn-secondary" type="button">Choose Chat</button>
            </div>`
         : `<button id="waChooseBtn" class="btn btn-ok" style="width:100%;margin-top:10px" type="button">Choose Chat on WhatsApp</button>`}`
    );
    document.querySelectorAll("[data-wa-tpl]").forEach((b) =>
      b.addEventListener("click", () => {
        const txt = build(b.dataset.waTpl);
        if (txt === null) return;
        document.querySelectorAll("[data-wa-tpl]").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        $("#waMsgText").value = txt;
      })
    );
    const go = (direct) => {
      const encoded = encodeURIComponent($("#waMsgText").value);
      if (encoded.length > 1800) {
        try { navigator.clipboard.writeText($("#waMsgText").value); } catch (e) {}
        showToast("Long message copied — paste if WhatsApp trims it.");
      }
      window.open(direct && waPhone ? `https://wa.me/${waPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`, "_blank", "noopener");
    };
    if ($("#waDirectBtn")) $("#waDirectBtn").addEventListener("click", () => go(true));
    if ($("#waChooseBtn")) $("#waChooseBtn").addEventListener("click", () => go(false));
  }

  function printA4(doc, isEstimate, isPurchase) {
    if (!doc) return;
    const s = DB.getState().settings || {};
    const docNo = isPurchase ? doc.purchaseNo : isEstimate ? doc.estimateNo : doc.billNo;
    const hidePrices = Boolean(isEstimate && doc.hidePrices);
    const showGst = Boolean(!isEstimate && doc.taxEnabled && !hidePrices);
    const showHsn = Boolean(s.showHsnOnBills !== false && !hidePrices && (showGst || isPurchase));
    const showMrpCol = Boolean(!isPurchase && !showGst && !hidePrices && s.showMrpOnBills !== false);
    const isInclusive = doc.taxMode === "inclusive";
    const items = doc.items || [];
    const gstRateGlobal = Number(doc.gstRate || 0);
    const discountAmt = Number(doc.discountAmount || 0);
    const rawSubtotal = items.reduce((sum, l) => {
      const rate = Number(isPurchase && l.costPrice !== undefined ? l.costPrice : l.price || 0);
      return sum + Number(l.qty || 0) * rate;
    }, 0) || Number(doc.subtotal || 0);
    const discFactor = rawSubtotal > 0 && discountAmt > 0 ? Math.max(0, 1 - discountAmt / rawSubtotal) : 1;

    const fmtNum2 = (n) => "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtQty = (q) => Number(Number(q || 0).toFixed(3));

    const savings = hidePrices || isPurchase ? 0 : items.reduce((sum, l) => {
      const diff = Number(l.mrp || 0) - Number(l.price || 0);
      return sum + (diff > 0 ? diff * Number(l.qty || 0) : 0);
    }, 0);

    const origTag = isPurchase ? "PURCHASE RECORD" : isEstimate ? "ESTIMATE / QUOTATION" : "ORIGINAL FOR RECIPIENT";
    const docTitle = isPurchase
      ? "Purchase Bill"
      : isEstimate
      ? "Estimate"
      : showGst
      ? "Tax Invoice"
      : "Bill of Supply";
    const partyLabel = isPurchase ? "Supplier" : "Bill To";
    const partyName = isPurchase ? doc.supplierName || "Supplier" : doc.customerName || "Walk-in Customer";
    const partyPhone = isPurchase ? doc.supplierPhone : doc.customerPhone;
    const partyAddr = isPurchase ? doc.supplierAddress : doc.customerAddress;
    const partyGstin = isPurchase ? doc.supplierGstin : doc.customerGstin;
    const detailsLabel = isPurchase ? "Purchase Details" : isEstimate ? "Estimate Details" : "Invoice Details";
    const noLabel = isPurchase ? "Purchase No." : isEstimate ? "Estimate No." : "Invoice No.";
    const payStatus = isEstimate
      ? "QUOTE"
      : Number(doc.balanceDue || 0) <= 0
      ? "PAID"
      : Number(doc.paidAmount || 0) > 0
      ? "PARTIAL"
      : "UNPAID";

    let totalQty = 0;
    let totalGstSum = 0;
    let totalLineAmtSum = 0;
    const slabMap = {};

    const rowsHtml = items.map((l, i) => {
      const qty = Number(l.qty || 0);
      const unitRate = Number(isPurchase && l.costPrice !== undefined ? l.costPrice : l.price || 0);
      const lineRate = Number(l.gstRate !== undefined && l.gstRate !== null && l.gstRate !== "" ? l.gstRate : gstRateGlobal);
      const effUnit = unitRate * discFactor;
      let taxableUnit = effUnit;
      let lineTaxable = effUnit * qty;
      let lineGst = 0;
      let lineTotal = lineTaxable;

      if (showGst && lineRate > 0) {
        if (isInclusive) {
          taxableUnit = effUnit / (1 + lineRate / 100);
          lineTaxable = taxableUnit * qty;
          lineGst = effUnit * qty - lineTaxable;
          lineTotal = effUnit * qty;
        } else {
          taxableUnit = effUnit;
          lineTaxable = taxableUnit * qty;
          lineGst = lineTaxable * (lineRate / 100);
          lineTotal = lineTaxable + lineGst;
        }
        const key = String(lineRate);
        if (!slabMap[key]) slabMap[key] = { rate: lineRate, taxable: 0, tax: 0 };
        slabMap[key].taxable += lineTaxable;
        slabMap[key].tax += lineGst;
      }

      totalQty += qty;
      totalGstSum += lineGst;
      totalLineAmtSum += lineTotal;

      const warInline = !hidePrices && s.showWarrantyField !== false && l.warranty
        ? `<span class="gsti-war-inline">Warranty: ${esc(l.warranty)}</span>`
        : "";

      if (hidePrices) {
        return `<tr>
          <td class="ctr">${i + 1}</td>
          <td><b>${esc(l.name)}</b>${warInline}</td>
          <td class="num"><b>${fmtQty(qty)}</b></td>
          <td class="ctr">${esc(l.unit || "—")}</td>
        </tr>`;
      }

      return `<tr>
        <td class="ctr">${i + 1}</td>
        <td><b>${esc(l.name)}</b>${warInline}</td>
        ${showHsn ? `<td class="ctr">${esc(l.hsn || l.sku || "—")}</td>` : ""}
        <td class="num">${fmtQty(qty)}</td>
        <td class="ctr">${esc(l.unit || "—")}</td>
        ${showMrpCol ? `<td class="num">${Number(l.mrp || 0) > 0 ? fmtNum2(l.mrp) : "—"}</td>` : ""}
        <td class="num">${fmtNum2(showGst ? taxableUnit : unitRate)}</td>
        ${showGst ? `<td class="num">${fmtNum2(lineGst)} <span style="color:#4b5563;font-size:9px">(${lineRate}%)</span></td>` : ""}
        <td class="num"><b>${fmtNum2(lineTotal)}</b></td>
      </tr>`;
    }).join("");

    const docTotalRaw = Number(doc.total !== undefined ? doc.total : totalLineAmtSum);
    const roundedTotal = s.enableRoundOff ? Math.round(docTotalRaw) : docTotalRaw;
    const roundOffDiff = roundedTotal - docTotalRaw;

    const slabKeys = Object.keys(slabMap).sort((a, b) => Number(a) - Number(b));
    const taxSummaryRows = showGst
      ? (slabKeys.length
          ? slabKeys.map((k) => {
              const sl = slabMap[k];
              const halfRate = sl.rate / 2;
              const halfTax = sl.tax / 2;
              return `<tr><td>SGST</td><td class="num">${fmtNum2(sl.taxable)}</td><td class="num">${halfRate}%</td><td class="num">${fmtNum2(halfTax)}</td></tr>
                      <tr><td>CGST</td><td class="num">${fmtNum2(sl.taxable)}</td><td class="num">${halfRate}%</td><td class="num">${fmtNum2(halfTax)}</td></tr>`;
            }).join("")
          : `<tr><td>SGST</td><td class="num">${fmtNum2(doc.taxable)}</td><td class="num">${gstRateGlobal / 2}%</td><td class="num">${fmtNum2(doc.sgst)}</td></tr>
             <tr><td>CGST</td><td class="num">${fmtNum2(doc.taxable)}</td><td class="num">${gstRateGlobal / 2}%</td><td class="num">${fmtNum2(doc.cgst)}</td></tr>`)
      : "";

    const showUpiQr = Boolean(s.upiId && !isEstimate && !isPurchase && s.showQrOnPrint !== false);
    const qrAmt = Number(doc.balanceDue > 0 ? doc.balanceDue : roundedTotal || 0).toFixed(2);

    $("#printArea").innerHTML = `
      <div class="gsti-page">
        <div class="gsti-orig">${origTag}</div>
        <div class="gsti-header">
          <div>
            <h1 class="gsti-biz-name">${esc(s.businessName || "POPY ELECTRICALS")}</h1>
            ${s.address ? `<div class="gsti-biz-line">${esc(s.address)}</div>` : ""}
            <div class="gsti-biz-line">Phone no.: ${esc((s.phones || []).join(", "))}</div>
            ${s.businessEmail ? `<div class="gsti-biz-line">Email: ${esc(s.businessEmail)}</div>` : ""}
            ${s.gstin ? `<div class="gsti-biz-line">GSTIN: ${esc(s.gstin)}</div>` : ""}
            ${s.businessState ? `<div class="gsti-biz-line">State: ${esc(s.businessState)}</div>` : ""}
          </div>
          <div class="gsti-logo-box"><img src="logo.png" alt="Logo" /></div>
        </div>

        <div class="gsti-title">${docTitle}</div>
        ${doc.status === "Cancelled" ? `<div class="gsti-cancelled-banner">CANCELLED DOCUMENT</div>` : ""}

        <div class="gsti-meta">
          <div class="gsti-meta-left">
            <div class="gsti-meta-label">${partyLabel}</div>
            <div class="gsti-party-name">${esc(partyName)}</div>
            ${partyAddr ? `<div>${esc(partyAddr)}</div>` : ""}
            ${partyPhone ? `<div>Contact No.: ${esc(partyPhone)}</div>` : ""}
            ${partyGstin && s.showGstinOnBills !== false ? `<div>GSTIN: ${esc(partyGstin)}</div>` : ""}
            ${isPurchase && doc.supplierBillNo ? `<div>Supplier Inv No.: <b>${esc(doc.supplierBillNo)}</b></div>` : ""}
          </div>
          <div class="gsti-meta-right">
            <div class="gsti-meta-label">${detailsLabel}</div>
            <div>${noLabel}: <b>${esc(docNo)}</b></div>
            <div>Date: <b>${esc(doc.date || "")}</b></div>
            ${!isEstimate ? `<div>Status: <b>${payStatus}</b> · Mode: <b>${esc(doc.paymentMethod || "Unpaid")}</b></div>` : ""}
          </div>
        </div>

        <table class="gsti-table">
          <thead>
            ${hidePrices
              ? `<tr><th class="ctr" style="width:32px">#</th><th>Item name</th><th class="num" style="width:74px">Quantity</th><th class="ctr" style="width:54px">Unit</th></tr>`
              : `<tr>
                  <th class="ctr" style="width:28px">#</th>
                  <th>Item name</th>
                  ${showHsn ? `<th class="ctr" style="width:72px">HSN/ SAC</th>` : ""}
                  <th class="num" style="width:54px">Quantity</th>
                  <th class="ctr" style="width:42px">Unit</th>
                  ${showMrpCol ? `<th class="num" style="width:68px">MRP</th>` : ""}
                  <th class="num" style="width:74px">Price/ Unit</th>
                  ${showGst ? `<th class="num" style="width:92px">GST</th>` : ""}
                  <th class="num" style="width:84px">Amount</th>
                </tr>`}
          </thead>
          <tbody>
            ${rowsHtml}
            ${!hidePrices ? `
              <tr class="gsti-total-row">
                <td></td>
                <td>Total</td>
                ${showHsn ? `<td></td>` : ""}
                <td class="num">${fmtQty(totalQty)}</td>
                <td></td>
                ${showMrpCol ? `<td></td>` : ""}
                <td></td>
                ${showGst ? `<td class="num">${fmtNum2(totalGstSum)}</td>` : ""}
                <td class="num">${fmtNum2(totalLineAmtSum)}</td>
              </tr>` : `
              <tr class="gsti-total-row">
                <td></td>
                <td>Total Qty</td>
                <td class="num">${fmtQty(totalQty)}</td>
                <td></td>
              </tr>`}
          </tbody>
        </table>

        <div class="gsti-summary-grid">
          <div class="gsti-tax-wrap">
            ${showGst ? `
              <table class="gsti-tax-table">
                <thead>
                  <tr>
                    <th>Tax type</th>
                    <th class="num">Taxable amount</th>
                    <th class="num">Rate</th>
                    <th class="num">Tax amount</th>
                  </tr>
                </thead>
                <tbody>${taxSummaryRows}</tbody>
              </table>` : ""}
          </div>
          <div class="gsti-totals-box">
            ${!hidePrices ? `<div class="gsti-trow"><span>Sub Total</span><span>${fmtNum2(showGst ? docTotalRaw : doc.subtotal || rawSubtotal)}</span></div>` : ""}
            ${!hidePrices && discountAmt > 0 && s.showDiscountOnBills !== false ? `<div class="gsti-trow"><span>Discount</span><span>- ${fmtNum2(discountAmt)}</span></div>` : ""}
            ${s.enableRoundOff && Math.abs(roundOffDiff) >= 0.005 ? `<div class="gsti-trow"><span>Round off</span><span>${roundOffDiff >= 0 ? "+" : "-"} ${fmtNum2(Math.abs(roundOffDiff))}</span></div>` : ""}
            <div class="gsti-trow grand"><span>Total</span><span>${fmtNum2(roundedTotal)}</span></div>
            ${!isEstimate ? `<div class="gsti-trow"><span>Paid (${esc(doc.paymentMethod || "Unpaid")})</span><span>${fmtNum2(doc.paidAmount)}</span></div>
            <div class="gsti-trow ${Number(doc.balanceDue || 0) > 0 ? "due" : "paid-ok"}"><span>Balance Due</span><span>${fmtNum2(doc.balanceDue)}</span></div>` : ""}
          </div>
        </div>

        <div class="gsti-words">
          <b>Invoice Amount in Words:</b> ${esc(DB.numberToIndianWords(roundedTotal))}
          ${savings > 0 && s.showMrpOnBills !== false ? `<div><span class="gsti-save">You Saved ${fmtNum2(savings)} on MRP!</span></div>` : ""}
        </div>

        ${doc.note ? `<div class="gsti-terms"><b>Note / Regards:</b> ${esc(doc.note)}</div>` : ""}
        <div class="gsti-terms"><b>Terms and Conditions:</b> ${esc(s.termsText || "Goods once sold will be exchanged within 7 days with original bill. Warranty as per manufacturer terms.")}</div>

        <div class="gsti-footer">
          <div>
            ${showUpiQr ? `
              <div class="gsti-upi-box">
                <img src="https://api.qrserver.com/v1/create-qr-code/?size=130x130&margin=4&data=${encodeURIComponent(`upi://pay?pa=${s.upiId}&pn=${s.upiName || s.businessName || "POPY ELECTRICALS"}&am=${qrAmt}&cu=INR&tn=${docNo}`)}" alt="UPI QR" onerror="this.style.display='none'" />
                <div>
                  <div style="font-weight:800;color:#111827;margin-bottom:2px">Scan to Pay via UPI</div>
                  <div><b>UPI ID:</b> ${esc(s.upiId)}</div>
                  ${s.upiName ? `<div><b>Payee:</b> ${esc(s.upiName)}</div>` : ""}
                </div>
              </div>` : ""}
          </div>
          ${s.showCustomerSign && !isPurchase ? `<div class="gsti-sign-box"><div style="visibility:hidden">For</div><div class="gsti-sign-space"></div><div class="gsti-sign-line">Customer Signature</div></div>` : ""}
          <div class="gsti-sign-box">
            <div>For : <b>${esc(s.businessName || "POPY ELECTRICALS")}</b></div>
            <div class="gsti-sign-space"></div>
            <div class="gsti-sign-line">Authorized Signatory</div>
          </div>
        </div>
      </div>`;
    window.print();
  }

  function openAuditLog() {
    const logs = DB.getState().auditLog || [];
    openModal(`Audit Log (${logs.length})`, logs.length ? logs.slice(0, 60).map((l) => `<div style="padding:8px 0;border-bottom:1px solid var(--border)"><div style="font-weight:700;font-size:13px">${esc(l.summary)}</div><div class="muted">${esc(new Date(l.timestamp).toLocaleString("en-IN"))} · ${esc(l.action)}</div></div>`).join("") : `<div class="muted">No entries yet.</div>`);
  }

  // ---------- Settings (incl. Logs Tab, Change Device Lock PIN & Vault TEAM_PIN) ----------
  function openSettings(initialTab) {
    const s = DB.getState().settings || {};
    const status = DB.getStatus();
    const tab = ["business", "sync", "features", "logs", "bin"].includes(initialTab) ? initialTab : "business";
    const logs = DB.getState().auditLog || [];
    const bin = DB.purgeExpiredBin(DB.getState().recycleBin || []);

    const tabsHtml = `
      <div class="subtabs" style="margin-bottom:14px">
        <button class="subtab-btn ${tab === "business" ? "active" : ""}" data-set-tab="business" type="button">Business</button>
        <button class="subtab-btn ${tab === "sync" ? "active" : ""}" data-set-tab="sync" type="button">Sync</button>
        <button class="subtab-btn ${tab === "features" ? "active" : ""}" data-set-tab="features" type="button">Features</button>
        <button class="subtab-btn ${tab === "logs" ? "active" : ""}" data-set-tab="logs" type="button">Logs (${logs.length})</button>
        <button class="subtab-btn ${tab === "bin" ? "active" : ""}" data-set-tab="bin" type="button">Bin (${bin.length})</button>
      </div>`;

    let body = tabsHtml;
    if (tab === "business") {
      body += `
        <div class="field"><label>Business Name</label><input id="setBizName" class="input" value="${esc(s.businessName)}" /></div>
        <div class="field"><label>Address</label><input id="setAddr" class="input" value="${esc(s.address)}" /></div>
        <div class="field"><label>Phones (comma separated)</label><input id="setPhones" class="input" value="${esc((s.phones || []).join(", "))}" /></div>
        <div class="row-2">
          <div class="field"><label>Business Email</label><input id="setBizEmail" class="input" type="email" value="${esc(s.businessEmail || "")}" /></div>
          <div class="field"><label>Website / Instagram</label><input id="setBizWeb" class="input" value="${esc(s.businessWebsite || "")}" /></div>
        </div>
        <div class="row-3">
          <div class="field"><label>Bill Prefix</label><input id="setBillPfx" class="input" value="${esc(s.billPrefix || "PE")}" /></div>
          <div class="field"><label>Est. Prefix</label><input id="setEstPfx" class="input" value="${esc(s.estimatePrefix || "EST")}" /></div>
          <div class="field"><label>Pur. Prefix</label><input id="setPurPfx" class="input" value="${esc(s.purchasePrefix || "PUR")}" /></div>
        </div>
        <div class="switch-row">
          <div><div style="font-weight:700;font-size:13px">Default GST On New Bills</div></div>
          <div style="display:flex;align-items:center;gap:6px">
            <select id="setTaxMode" class="select" style="width:112px;min-height:35px;font-size:12px">
              <option value="exclusive" ${s.defaultTaxMode !== "inclusive" ? "selected" : ""}>Without GST</option>
              <option value="inclusive" ${s.defaultTaxMode === "inclusive" ? "selected" : ""}>With GST</option>
            </select>
            <input id="setGstRate" class="input" style="width:58px;min-height:35px" type="number" value="${s.gstRate || 18}"/>
            <input id="setTaxOn" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.taxEnabled ? "checked" : ""}/>
          </div>
        </div>
        <div class="row-2">
          <div class="field"><label>GSTIN (optional)</label><input id="setGstin" class="input" value="${esc(s.gstin || "")}" /></div>
          <div class="field"><label>State (on Tax Invoice)</label><input id="setBizState" class="input" placeholder="32-Kerala" value="${esc(s.businessState || "32-Kerala")}" /></div>
        </div>
        <div class="field"><label>Default Low-Stock Alert</label><input id="setDefLow" class="input" type="number" value="${s.defaultLowStock || 5}" /></div>
        <div class="row-2">
          <div class="field"><label>UPI ID</label><input id="setUpiId" class="input" placeholder="name@upi" value="${esc(s.upiId || "")}" /></div>
          <div class="field"><label>UPI Payee Name</label><input id="setUpiName" class="input" value="${esc(s.upiName || "")}" /></div>
        </div>
        <div class="field"><label>Google Review Link</label><input id="setReview" class="input" value="${esc(s.googleReviewUrl || "")}" /></div>
        <div class="field"><label>Bill Regards (Sale Invoices)</label><textarea id="setBillReg" class="textarea">${esc(s.billRegards || s.defaultNote || "")}</textarea></div>
        <div class="field"><label>Estimate Regards (Inquiries)</label><textarea id="setEstReg" class="textarea">${esc(s.estimateRegards || "")}</textarea></div>
        <div class="field"><label>Payment Receipt Regards</label><textarea id="setRecReg" class="textarea">${esc(s.receiptRegards || "")}</textarea></div>
        <div class="field"><label>Purchase Bill Default Note</label><textarea id="setPurNote" class="textarea">${esc(s.purchaseNote || "")}</textarea></div>
        <div class="field"><label>Invoice Terms & Conditions</label><textarea id="setTerms" class="textarea">${esc(s.termsText || "")}</textarea></div>
        <button id="saveBizBtn" class="btn btn-primary" style="width:100%" type="button">Save & Sync Business Info</button>
      `;
    } else if (tab === "features") {
      const isDark = getCurrentTheme() === "dark";
      body += `
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Dark Mode Theme</div><div class="muted">Off = White & Light Red showroom theme</div></div><input id="togTheme" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${isDark ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Credit Limit Warning</div><div class="muted">Alert when buyer reaches credit limit</div></div><input id="togCredit" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.enableCreditLimitWarning !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Last-Sold Price Memory</div><div class="muted">Auto-suggest last rate sold to repeat buyer</div></div><input id="togLastPrice" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.enableLastPriceMemory !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Electrician Commission Tracker</div><div class="muted">Track referral % or ₹ on contractor bills</div></div><input id="togComm" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.enableCommissionTracker !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Statement HD PNG Share</div><div class="muted">Shareable account statement images</div></div><input id="togStmt" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.enableStatementShare !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Standalone Payment Receipt PNG</div><div class="muted">Auto-generate receipt when payment is logged</div></div><input id="togPayRec" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.enablePaymentReceipt !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Hide Unit Prices on New Estimates</div><div class="muted">Default anti-competitor mode (Name + Qty + Total only)</div></div><input id="togEstHide" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.defaultEstimateHidePrices ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Daily Cash / Galla Close (Future)</div><div class="muted">Show daily cash drawer closing tally on Home</div></div><input id="togGalla" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.enableGallaClose ? "checked" : ""}/></div>
        <hr style="border:none;border-top:1px solid var(--border);margin:10px 0"/>
        <div style="font-weight:800;font-size:12.5px;color:var(--muted);text-transform:uppercase;letter-spacing:0.4px;margin-bottom:6px">Items & Bill Display Options</div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Show MRP on Items List</div><div class="muted">Off = cleaner compact item cards</div></div><input id="togMrpItems" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.showMrpOnItems ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Show MRP on Bills & Print</div><div class="muted">Display MRP column on invoices</div></div><input id="togMrpBills" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.showMrpOnBills !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Show Discount on Bills</div><div class="muted">Enable discount box while billing</div></div><input id="togDiscBills" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.showDiscountOnBills !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Show HSN on Bills & Print</div><div class="muted">Include HSN column on GST Tax Invoice</div></div><input id="togHsnBills" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.showHsnOnBills !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Show Warranty Field</div><div class="muted">Show warranty input on Bill lines & Print</div></div><input id="togWarField" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.showWarrantyField !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Auto-Round Off Grand Total</div><div class="muted">Round ₹1,234.60 → ₹1,235 on Print</div></div><input id="togRoundOff" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.enableRoundOff ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Show UPI QR on A4 Print</div><div class="muted">Embed scannable QR on printed bills</div></div><input id="togQrPrint" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.showQrOnPrint !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Show Customer Signature on A4</div><div class="muted">Adds signature line for credit/Udhar bills</div></div><input id="togCustSign" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.showCustomerSign ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Show Buyer GSTIN on Bills & Print</div><div class="muted">Display buyer GSTIN on B2B invoices</div></div><input id="togGstinBills" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.showGstinOnBills !== false ? "checked" : ""}/></div>
        <div class="switch-row"><div><div style="font-weight:700;font-size:13px">Out-of-Stock Warning on Billing</div><div class="muted">Toast alert when billing at 0 or negative stock</div></div><input id="togWarnOos" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.warnOutOfStock !== false ? "checked" : ""}/></div>
        <div class="muted" style="text-align:center;margin-top:8px">All feature toggles auto-save instantly.</div>
      `;
    } else if (tab === "logs") {
      body += `
        <div class="search-bar"><input id="logSearchInput" class="input" placeholder="Search logs (bill, stock, sync, payment)…" /></div>
        <button id="expLogsCsvBtn" class="btn btn-secondary btn-sm" style="margin-bottom:8px" type="button">Export Logs CSV</button>
        <div id="logsListWrap" style="max-height:52vh;overflow-y:auto"></div>
      `;
    } else if (tab === "bin") {
      const nowMs = Date.now();
      body += `
        <p class="muted" style="margin-top:0">Deleted bills, estimates, purchases, items & parties stay here for <b>30 days</b>, then auto-delete forever.</p>
        <div style="max-height:55vh;overflow-y:auto">
          ${bin.length ? bin.map((entry) => {
            const daysLeft = Math.max(0, Math.ceil((30 * 86400000 - (nowMs - DB.parseTs(entry.deletedAt))) / 86400000));
            return `
              <div class="rec-card" style="padding:10px;margin-bottom:8px">
                <div class="rec-top">
                  <div>
                    <div class="rec-title">${esc(entry.label)}</div>
                    <div class="muted">${esc(entry.col)} · Deleted ${esc(new Date(entry.deletedAt).toLocaleDateString("en-IN"))} · <b>${daysLeft}d left</b></div>
                  </div>
                </div>
                <div class="rec-actions">
                  <button class="btn btn-ok btn-sm" data-bin-restore="${esc(entry.id)}" type="button">Restore</button>
                  <button class="btn btn-secondary btn-sm" data-bin-dl="${esc(entry.id)}" type="button">Download</button>
                  <button class="btn btn-danger btn-sm" data-bin-purge="${esc(entry.id)}" type="button">Delete Forever</button>
                </div>
              </div>`;
          }).join("") : `<div class="empty-state">Recycle Bin is empty!</div>`}
        </div>
      `;
    } else {
      const usage = DB.computeUsageStats(DB.getState());
      body += `
        <div class="card" style="background:var(--bg);margin-bottom:10px">
          <div><b>Firebase:</b> ${status.firebaseConnected ? "Connected" : esc(status.firebaseError || "Offline / Not signed in")}</div>
          <div><b>Google Sheets:</b> ${status.sheetsConnected ? "Synced" : esc(status.sheetsError || "Not synced")}</div>
        </div>
        <details style="margin-bottom:12px">
          <summary style="cursor:pointer;font-weight:700;font-size:13px;padding:8px 0;color:var(--muted)">Advanced / Developer Settings</summary>
          <div class="card" style="background:var(--bg);margin-bottom:10px">
            <div style="font-weight:800;font-size:13px;margin-bottom:6px">Storage & Free-Tier Usage (Est.)</div>
            <div class="muted" style="margin-bottom:4px">📱 <b>LocalStorage:</b> ${usage.localKb} KB / 5,120 KB (${usage.localPct}%)</div>
            <div class="muted" style="margin-bottom:4px">🔥 <b>Firebase Firestore:</b> ${usage.firestoreDocs} docs (~ ${usage.firestoreEstKb} KB / 1 GiB)</div>
            <div class="muted" style="margin-bottom:4px">📊 <b>Google Sheets:</b> ${usage.sheetsRows} rows (~ ${usage.sheetsCells.toLocaleString("en-IN")} / 10,000,000 cells)</div>
            <div class="muted">🖼 <b>Google Drive Photos:</b> ${usage.photoCount} photo(s) (~ ${usage.driveEstMb} MB / 15 GB)</div>
          </div>
          <div class="field"><label>Apps Script Web App URL (/exec)</label><input id="setGsUrl" class="input" value="${esc(s.sheetsWebAppUrl || (CFG.googleSheets && CFG.googleSheets.webAppUrl) || "")}" /></div>
          <div class="field"><label>Sheets TEAM_PIN (saves to private Firestore Vault for owner)</label><input id="setGsPin" class="input pin-mask" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" placeholder="Leave blank to keep" /></div>
          <button id="saveSyncBtn" class="btn btn-primary" style="width:100%" type="button">Save Sync Config</button>
        </details>

        <h4 style="margin:10px 0 6px">Change Device Lock PIN</h4>
        <div class="row-2"><input id="chgOldPin" class="input pin-mask" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" inputmode="numeric" placeholder="Current PIN" /><input id="chgNewPin" class="input pin-mask" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" inputmode="numeric" placeholder="New PIN (4+)" /></div>
        <button id="chgPinBtn" class="btn btn-secondary btn-sm" style="margin-top:8px;margin-bottom:12px" type="button">Update Lock PIN</button>

        ${DB.isAdminUser() ? `
          <hr style="border:none;border-top:1px solid var(--border);margin:10px 0"/>
          <h4 style="margin:0 0 6px">Team Access (Owner Only)</h4>
          <div class="field"><input id="newStaffName" class="input" placeholder="Staff Name (optional)" /></div>
          <div class="row-2" style="margin-bottom:8px"><input id="newStaffEmail" class="input" type="email" autocomplete="off" data-lpignore="true" placeholder="staff@email.com" /><input id="newStaffPass" class="input pin-mask" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" placeholder="Password (6+)" /></div>
          <button id="addStaffBtn" class="btn btn-navy btn-sm" style="margin-bottom:8px" type="button">+ Add Staff User</button>
          <div id="staffListWrap" class="muted">Loading team list…</div>
        ` : ""}

        <hr style="border:none;border-top:1px solid var(--border);margin:12px 0"/>
        <div class="muted" style="margin-bottom:6px"><b>Export / Backup Data</b></div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">
          <button id="expBillsCsv" class="btn btn-secondary btn-sm" type="button">Bills CSV</button>
          <button id="expPurCsv" class="btn btn-secondary btn-sm" type="button">Purchases CSV</button>
          <button id="expItemsCsv" class="btn btn-secondary btn-sm" type="button">Items CSV</button>
          <button id="expExpCsv" class="btn btn-secondary btn-sm" type="button">Expenses CSV</button>
          <button id="expCustCsv" class="btn btn-secondary btn-sm" type="button">Buyers CSV</button>
          <button id="expSupCsv" class="btn btn-secondary btn-sm" type="button">Suppliers CSV</button>
          <button id="expPayCsv" class="btn btn-secondary btn-sm" type="button">Payments CSV</button>
          <button id="expJsonBtn" class="btn btn-secondary btn-sm" type="button">JSON Backup</button>
          <label class="btn btn-navy btn-sm" style="cursor:pointer">JSON Restore<input id="impJsonInput" type="file" accept=".json" hidden/></label>
        </div>
        <div class="row-2">
          <button id="lockAppBtn" class="btn btn-secondary btn-sm" type="button">Lock Counter</button>
          <button id="settingsAuthBtn" class="btn btn-danger btn-sm" type="button">${status.userEmail ? "Sign Out Cloud" : "Cloud Login"}</button>
        </div>
      `;
    }

    openModal("Settings", body);

    document.querySelectorAll("[data-set-tab]").forEach((b) =>
      b.addEventListener("click", () => openSettings(b.dataset.setTab))
    );

    if (tab === "business") {
      $("#saveBizBtn").addEventListener("click", () => {
        DB.updateSettings({
          businessName: $("#setBizName").value.trim() || "POPY ELECTRICALS",
          address: $("#setAddr").value.trim(),
          phones: $("#setPhones").value.split(",").map((x) => x.trim()).filter(Boolean),
          businessEmail: $("#setBizEmail").value.trim(),
          businessWebsite: $("#setBizWeb").value.trim(),
          billPrefix: $("#setBillPfx").value.trim() || "PE",
          estimatePrefix: $("#setEstPfx").value.trim() || "EST",
          purchasePrefix: $("#setPurPfx").value.trim() || "PUR",
          taxEnabled: $("#setTaxOn").checked,
          defaultTaxMode: $("#setTaxMode").value,
          gstRate: Number($("#setGstRate").value || 18),
          gstin: $("#setGstin").value.trim().toUpperCase(),
          businessState: $("#setBizState").value.trim() || "32-Kerala",
          defaultLowStock: Number($("#setDefLow").value || 5),
          upiId: $("#setUpiId").value.trim(),
          upiName: $("#setUpiName").value.trim(),
          googleReviewUrl: $("#setReview").value.trim(),
          defaultNote: $("#setBillReg").value,
          billRegards: $("#setBillReg").value,
          estimateRegards: $("#setEstReg").value,
          receiptRegards: $("#setRecReg").value,
          purchaseNote: $("#setPurNote").value,
          termsText: $("#setTerms").value.trim(),
        });
        closeModal();
        showToast("Business info saved & synced!");
      });
    } else if (tab === "features") {
      $("#togTheme").addEventListener("change", (e) => applyTheme(e.target.checked ? "dark" : "light"));
      const autoSaveFeats = () => {
        DB.updateSettings({
          enableCreditLimitWarning: $("#togCredit").checked,
          enableLastPriceMemory: $("#togLastPrice").checked,
          enableCommissionTracker: $("#togComm").checked,
          enableStatementShare: $("#togStmt").checked,
          enablePaymentReceipt: $("#togPayRec").checked,
          defaultEstimateHidePrices: $("#togEstHide").checked,
          enableGallaClose: $("#togGalla") ? $("#togGalla").checked : false,
          showMrpOnItems: $("#togMrpItems") ? $("#togMrpItems").checked : false,
          showMrpOnBills: $("#togMrpBills") ? $("#togMrpBills").checked : true,
          showDiscountOnBills: $("#togDiscBills") ? $("#togDiscBills").checked : true,
          showHsnOnBills: $("#togHsnBills") ? $("#togHsnBills").checked : true,
          showWarrantyField: $("#togWarField") ? $("#togWarField").checked : true,
          enableRoundOff: $("#togRoundOff") ? $("#togRoundOff").checked : false,
          showQrOnPrint: $("#togQrPrint") ? $("#togQrPrint").checked : true,
          showCustomerSign: $("#togCustSign") ? $("#togCustSign").checked : false,
          showGstinOnBills: $("#togGstinBills") ? $("#togGstinBills").checked : true,
          warnOutOfStock: $("#togWarnOos") ? $("#togWarnOos").checked : true,
        });
        showToast("Saved!");
      };
      ["#togCredit", "#togLastPrice", "#togComm", "#togStmt", "#togPayRec", "#togEstHide", "#togGalla", "#togMrpItems", "#togMrpBills", "#togDiscBills", "#togHsnBills", "#togWarField", "#togRoundOff", "#togQrPrint", "#togCustSign", "#togGstinBills", "#togWarnOos"].forEach((sel) => {
        const el = $(sel);
        if (el) el.addEventListener("change", autoSaveFeats);
      });
    } else if (tab === "logs") {
      const drawLogs = (q) => {
        const needle = String(q || "").trim().toLowerCase();
        const filtered = logs.filter((l) => !needle || String(l.summary || "").toLowerCase().includes(needle) || String(l.action || "").toLowerCase().includes(needle) || String(l.entityType || "").toLowerCase().includes(needle));
        $("#logsListWrap").innerHTML = filtered.length
          ? filtered.slice(0, 150).map((l) => `<div style="padding:8px 0;border-bottom:1px solid var(--border)"><div style="font-weight:700;font-size:13px">${esc(l.summary)}</div><div class="muted">${esc(new Date(l.timestamp).toLocaleString("en-IN"))} · <b>${esc(l.action)}</b> · ${esc(l.entityType)}</div></div>`).join("")
          : `<div class="empty-state">No matching logs.</div>`;
      };
      drawLogs("");
      $("#logSearchInput").addEventListener("input", (e) => drawLogs(e.target.value));
      $("#expLogsCsvBtn").addEventListener("click", () => downloadFile(DB.rowsToCsv(["timestamp", "actor", "action", "entityType", "entityId", "summary"], logs), `popy-logs-${todayStr()}.csv`, "text/csv;charset=utf-8"));
    } else if (tab === "bin") {
      document.querySelectorAll("[data-bin-restore]").forEach((btn) => btn.addEventListener("click", () => {
        const res = DB.restoreFromBin(btn.dataset.binRestore);
        showToast(res.ok ? `Restored ${res.entry.label}!` : res.error);
        render();
        openSettings("bin");
      }));
      document.querySelectorAll("[data-bin-dl]").forEach((btn) => btn.addEventListener("click", () => {
        const entry = bin.find((x) => x.id === btn.dataset.binDl);
        if (entry) downloadFile(JSON.stringify(entry, null, 2), `deleted-${entry.label}.json`, "application/json");
      }));
      document.querySelectorAll("[data-bin-purge]").forEach((btn) => btn.addEventListener("click", () => {
        if (!confirm("Permanently delete this item from Recycle Bin? Cannot be undone.")) return;
        DB.purgeBinItem(btn.dataset.binPurge);
        openSettings("bin");
      }));
    } else {
      $("#saveSyncBtn").addEventListener("click", async () => {
        const pin = $("#setGsPin").value.trim();
        if (pin) await DB.saveTeamPinToVault(pin);
        DB.updateSettings({ sheetsWebAppUrl: $("#setGsUrl").value.trim() });
        showToast("Sync settings saved!");
      });
      $("#chgPinBtn").addEventListener("click", async () => {
        const res = await DB.changeLocalDevicePin($("#chgOldPin").value, $("#chgNewPin").value);
        if (res.ok) { $("#chgOldPin").value = ""; $("#chgNewPin").value = ""; showToast("Device Lock PIN updated!"); }
        else showToast(res.error);
      });
      if (DB.isAdminUser()) {
        const loadStaff = async () => {
          const wrap = $("#staffListWrap");
          if (!wrap) return;
          try {
            const users = await DB.listAllowedUsers();
            wrap.innerHTML = users.length ? users.map((u) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid var(--border);gap:6px"><div><div style="font-weight:700;font-size:13px">${esc(u.name || u.email)}</div><div class="muted">${esc(u.email)} · ${u.active ? "Active" : "Blocked"}</div></div><div style="display:flex;gap:5px"><button class="btn btn-secondary btn-sm" data-reset-staff="${esc(u.email)}" type="button">Reset Pass</button><button class="btn ${u.active ? "btn-danger" : "btn-ok"} btn-sm" data-toggle-staff="${esc(u.email)}" data-next-active="${u.active ? "0" : "1"}" type="button">${u.active ? "Disable Access" : "Enable"}</button></div></div>`).join("") : "No staff added yet.";
            wrap.querySelectorAll("[data-reset-staff]").forEach((btn) => btn.addEventListener("click", async () => {
              const r = await DB.sendPasswordReset(btn.dataset.resetStaff);
              showToast(r.ok ? `Reset email sent to ${btn.dataset.resetStaff}!` : r.error);
            }));
            wrap.querySelectorAll("[data-toggle-staff]").forEach((btn) => btn.addEventListener("click", async () => {
              const r = await DB.setStaffActive(btn.dataset.toggleStaff, btn.dataset.nextActive === "1");
              showToast(r.ok ? "Access updated!" : r.error); loadStaff();
            }));
          } catch (e) { wrap.textContent = "Publish firestore.rules to manage team."; }
        };
        loadStaff();
        $("#addStaffBtn").addEventListener("click", async () => {
          const em = $("#newStaffEmail").value.trim();
          const r = await DB.addStaffUser(em, $("#newStaffPass").value, $("#newStaffName").value.trim());
          if (r.ok && r.existingUser) showToast(`Enabled ${em}. Old password kept — tap Reset Pass to change it.`);
          else showToast(r.ok ? "Staff added!" : r.error);
          if (r.ok) { $("#newStaffName").value = ""; $("#newStaffEmail").value = ""; $("#newStaffPass").value = ""; loadStaff(); }
        });
      }
      $("#expBillsCsv").addEventListener("click", () => downloadFile(DB.exportBillsCsv(), `popy-bills-${todayStr()}.csv`, "text/csv;charset=utf-8"));
      $("#expPurCsv").addEventListener("click", () => downloadFile(DB.exportPurchasesCsv(), `popy-purchases-${todayStr()}.csv`, "text/csv;charset=utf-8"));
      $("#expItemsCsv").addEventListener("click", () => downloadFile(DB.exportItemsCsv(), `popy-items-${todayStr()}.csv`, "text/csv;charset=utf-8"));
      $("#expExpCsv").addEventListener("click", () => downloadFile(DB.exportExpensesCsv(), `popy-expenses-${todayStr()}.csv`, "text/csv;charset=utf-8"));
      $("#expCustCsv").addEventListener("click", () => downloadFile(DB.exportCustomersCsv(), `popy-buyers-${todayStr()}.csv`, "text/csv;charset=utf-8"));
      $("#expSupCsv").addEventListener("click", () => downloadFile(DB.exportSuppliersCsv(), `popy-suppliers-${todayStr()}.csv`, "text/csv;charset=utf-8"));
      $("#expPayCsv").addEventListener("click", () => downloadFile(DB.exportPaymentsCsv(), `popy-payments-${todayStr()}.csv`, "text/csv;charset=utf-8"));
      $("#expJsonBtn").addEventListener("click", () => downloadFile(DB.exportJson(), `popy-backup-${todayStr()}.json`, "application/json"));
      $("#impJsonInput").addEventListener("change", async (e) => {
        const f = e.target.files && e.target.files[0]; if (!f) return;
        try { await DB.restoreFromJson(JSON.parse(await f.text())); closeModal(); showToast("JSON restored & synced!"); }
        catch (err) { showToast("Invalid JSON file."); }
      });
      $("#lockAppBtn").addEventListener("click", () => { unlockedSession = false; closeModal(); showGate(); });
      $("#settingsAuthBtn").addEventListener("click", async () => { clearUnlockTs(); if (status.userEmail) await DB.signOutUser(); unlockedSession = false; offlineBypass = false; closeModal(); showGate(); });
    }
  }

  // ---------- Main Render & Binding ----------
  function render() {
    updateHeaderStatus();
    const state = DB.getState();
    document.querySelectorAll(".nav-btn").forEach((b) => {
      const go = b.dataset.go;
      let isAct = false;
      if (go === "estimates") isAct = activeTab === "sales" && salesSub === "estimates";
      else if (go === "bills") isAct = activeTab === "sales" && salesSub === "bills";
      else if (go === "udhar") isAct = activeTab === "sales" && salesSub === "udhar";
      else if (go === "warranty") isAct = activeTab === "sales" && salesSub === "warranty";
      else if (go === "items") isAct = activeTab === "stock" && stockSub === "items";
      else if (go === "purchases") isAct = activeTab === "stock" && stockSub === "purchases";
      else if (go === "suppliers") isAct = activeTab === "stock" && stockSub === "suppliers";
      else if (go === "reorder") isAct = activeTab === "stock" && stockSub === "reorder";
      else isAct = b.dataset.tab === activeTab;
      b.classList.toggle("active", isAct);
    });
    const main = $("#appMain");
    if (activeTab === "dashboard") main.innerHTML = renderDashboard(state);
    else if (activeTab === "sales") main.innerHTML = renderSalesTab(state);
    else if (activeTab === "stock") main.innerHTML = renderStockTab(state);
    else if (activeTab === "reports") main.innerHTML = renderReportsTab(state);
    else if (activeTab === "expenses") main.innerHTML = renderExpensesTab(state);
    bindEvents(state);
  }

  function bindDynamicListClicks(state) {
    document.querySelectorAll("[data-go-reorder-badge]").forEach((b) => b.addEventListener("click", () => { activeTab = "stock"; stockSub = "reorder"; render(); }));
    document.querySelectorAll("[data-home-go]").forEach((b) => b.addEventListener("click", () => {
      const go = b.dataset.homeGo;
      if (go === "paylink") return openCustomPaymentLinkModal();
      if (go === "settings") return openSettings("business");
      if (go === "estimates") { activeTab = "sales"; salesSub = "estimates"; }
      else if (go === "bills") { activeTab = "sales"; salesSub = "bills"; }
      else if (go === "udhar") { activeTab = "sales"; salesSub = "udhar"; }
      else if (go === "warranty") { activeTab = "sales"; salesSub = "warranty"; }
      else if (go === "items") { activeTab = "stock"; stockSub = "items"; }
      else if (go === "purchases") { activeTab = "stock"; stockSub = "purchases"; }
      else if (go === "suppliers") { activeTab = "stock"; stockSub = "suppliers"; }
      else if (go === "reorder") { activeTab = "stock"; stockSub = "reorder"; }
      else if (go === "reports") { activeTab = "reports"; }
      else if (go === "expenses") { activeTab = "expenses"; }
      render();
    }));
    document.querySelectorAll("[data-edit-exp]").forEach((b) => b.addEventListener("click", () => openExpenseEditor(state.expenses.find((x) => x.id === b.dataset.editExp))));
    document.querySelectorAll("[data-delete-exp]").forEach((b) => b.addEventListener("click", () => {
      const e = state.expenses.find((x) => x.id === b.dataset.deleteExp);
      if (e && confirm(`Delete "${e.title}"?`)) DB.deleteRecord("expenses", e.id, `Deleted expense ${e.title}`);
    }));
    document.querySelectorAll("[data-zoom]").forEach((img) =>
      img.addEventListener("click", () => openPhotoZoom(img.dataset.zoom, img.dataset.ztitle))
    );
    document.querySelectorAll("[data-dup-bill]").forEach((b) => b.addEventListener("click", () => {
      const src = DB.getState().bills.find((x) => x.id === b.dataset.dupBill);
      if (!src) return;
      const copy = JSON.parse(JSON.stringify(src));
      delete copy.id; delete copy.billNo;
      copy.date = todayStr(); copy.paidAmount = 0; copy.cashPaid = 0; copy.upiPaid = 0; copy.allocatedFromPayments = 0; copy.fifoCash = 0; copy.fifoUpi = 0; delete copy.tenderedCash; copy.balanceDue = Number(copy.total || 0); copy.paymentMethod = "Unpaid"; copy.status = "Active";
      openDocEditor("bill", null, copy);
    }));
    document.querySelectorAll("[data-dup-est]").forEach((b) => b.addEventListener("click", () => {
      const src = DB.getState().estimates.find((x) => x.id === b.dataset.dupEst);
      if (!src) return;
      const copy = JSON.parse(JSON.stringify(src));
      delete copy.id; delete copy.estimateNo; delete copy.convertedBillId;
      copy.date = todayStr(); copy.status = "Active";
      openDocEditor("estimate", null, copy);
    }));
    if ($("#itemsShowMoreBtn")) {
      $("#itemsShowMoreBtn").addEventListener("click", () => {
        itemPageLimit += 40;
        $("#itemListWrap").innerHTML = renderItemsListHtml(DB.getState());
        bindDynamicListClicks(DB.getState());
      });
    }
    document.querySelectorAll("[data-sup-filter]").forEach((b) => b.addEventListener("click", () => { supFilter = b.dataset.supFilter; render(); }));
    document.querySelectorAll("[data-edit-bill]").forEach((b) => b.addEventListener("click", () => openDocEditor("bill", state.bills.find((x) => x.id === b.dataset.editBill))));
    document.querySelectorAll("[data-wa-bill]").forEach((b) => b.addEventListener("click", () => openWhatsAppComposer(state.bills.find((x) => x.id === b.dataset.waBill), false)));
    document.querySelectorAll("[data-receipt-bill]").forEach((b) => b.addEventListener("click", () => openCompactReceiptModal(state.bills.find((x) => x.id === b.dataset.receiptBill), false)));
    document.querySelectorAll("[data-print-bill]").forEach((b) => b.addEventListener("click", () => printA4(state.bills.find((x) => x.id === b.dataset.printBill), false)));
      document.querySelectorAll("[data-cancel-bill]").forEach((b) => b.addEventListener("click", () => {
      const doc = state.bills.find((x) => x.id === b.dataset.cancelBill);
      if (!doc || !confirm(`Cancel ${doc.billNo}? Stock & linked payments will be reversed.`)) return;
      const cancelled = { ...doc, status: "Cancelled", commissionAmount: 0, balanceDue: 0 };
      const cleanPay = DB.cleanupPaymentsForDoc(doc.id, DB.getState());
      cleanPay.deletedPaymentIds.forEach((pid) => DB.deleteRecord("payments", pid, `Removed payment tied to cancelled ${doc.billNo}`));
      if (cleanPay.updatedPayments.length) DB.batchUpsertRecords("payments", cleanPay.updatedPayments, `Reversed allocation for ${doc.billNo}`);
      DB.upsertRecord("bills", cancelled, `Cancelled ${doc.billNo}`, DB.applyStockDeltas(DB.getState().items, DB.computeStockDeltas(doc, cancelled)));
      render();
      showToast(`${doc.billNo} cancelled & Income updated.`);
    }));
    document.querySelectorAll("[data-delete-bill]").forEach((b) => b.addEventListener("click", () => {
      const doc = state.bills.find((x) => x.id === b.dataset.deleteBill);
      if (!doc || !confirm(`Delete ${doc.billNo}? Linked payments will also be cleaned up.`)) return;
      const cleanPay = DB.cleanupPaymentsForDoc(doc.id, DB.getState());
      cleanPay.deletedPaymentIds.forEach((pid) => DB.deleteRecord("payments", pid, `Removed payment tied to deleted ${doc.billNo}`));
      if (cleanPay.updatedPayments.length) DB.batchUpsertRecords("payments", cleanPay.updatedPayments, `Reversed allocation for deleted ${doc.billNo}`);
      DB.deleteRecord("bills", doc.id, `Deleted ${doc.billNo}`, DB.applyStockDeltas(DB.getState().items, DB.computeStockDeltas(doc, null)));
      render();
      showToast(`${doc.billNo} deleted & moved to Recycle Bin.`);
    }));

    document.querySelectorAll("[data-edit-est]").forEach((b) => b.addEventListener("click", () => openDocEditor("estimate", state.estimates.find((x) => x.id === b.dataset.editEst))));
    document.querySelectorAll("[data-wa-est]").forEach((b) => b.addEventListener("click", () => openWhatsAppComposer(state.estimates.find((x) => x.id === b.dataset.waEst), true)));
    document.querySelectorAll("[data-receipt-est]").forEach((b) => b.addEventListener("click", () => openCompactReceiptModal(state.estimates.find((x) => x.id === b.dataset.receiptEst), true)));
    document.querySelectorAll("[data-print-est]").forEach((b) => b.addEventListener("click", () => printA4(state.estimates.find((x) => x.id === b.dataset.printEst), true)));
    document.querySelectorAll("[data-delete-est]").forEach((b) => b.addEventListener("click", () => {
      const doc = state.estimates.find((x) => x.id === b.dataset.deleteEst);
      if (doc && confirm(`Delete ${doc.estimateNo}?`)) DB.deleteRecord("estimates", doc.id, `Deleted ${doc.estimateNo}`);
    }));
    document.querySelectorAll("[data-convert-est]").forEach((b) => b.addEventListener("click", () => {
      if (b.disabled) return;
      b.disabled = true;
      const est = DB.getState().estimates.find((x) => x.id === b.dataset.convertEst);
      if (!est || est.convertedBillId) return;
      const s = DB.getState().settings || {};
      const today = todayStr();
      const newItems = (est.items || []).map((l) => ({
        ...l,
        warrantyUntil: l.warranty ? DB.computeWarrantyUntil(today, l.warranty) : "",
      }));
      const newBill = {
        ...est,
        items: newItems,
        id: genId("bill"),
        billNo: nextNumber("bills", s.billPrefix || "PE", "billNo"),
        date: today,
        paidAmount: 0,
        cashPaid: 0,
        upiPaid: 0,
        balanceDue: Number(est.total || 0),
        paymentMethod: "Unpaid",
        status: "Active",
        hidePrices: false,
      };
      delete newBill.estimateNo;
      delete newBill.convertedBillId;
      DB.upsertRecord("bills", newBill, `Converted ${est.estimateNo} → ${newBill.billNo}`, DB.applyStockDeltas(DB.getState().items, DB.computeStockDeltas(null, newBill)));
      DB.upsertRecord("estimates", { ...est, convertedBillId: newBill.id }, `Converted ${est.estimateNo}`);
      salesSub = "bills"; showToast(`Converted to ${newBill.billNo}!`);
    }));

    document.querySelectorAll("[data-stock-adj]").forEach((b) => b.addEventListener("click", () => {
      const it = state.items.find((x) => x.id === b.dataset.stockAdj);
      if (it) DB.upsertRecord("items", { ...it, stock: Math.max(0, Number(it.stock || 0) + Number(b.dataset.delta || 0)) }, `Adjusted ${it.name}`);
    }));
    document.querySelectorAll("[data-edit-item]").forEach((b) => b.addEventListener("click", () => openItemEditor(state.items.find((x) => x.id === b.dataset.editItem))));
    document.querySelectorAll("[data-delete-item]").forEach((b) => b.addEventListener("click", () => {
      const it = state.items.find((x) => x.id === b.dataset.deleteItem);
      if (it && confirm(`Delete ${it.name}?`)) DB.deleteRecord("items", it.id, `Deleted ${it.name}`);
    }));

    document.querySelectorAll("[data-view-pur]").forEach((b) => b.addEventListener("click", () => openPurchaseViewModal(state.purchases.find((x) => x.id === b.dataset.viewPur))));
    document.querySelectorAll("[data-mark-paid-pur]").forEach((b) => b.addEventListener("click", () => openMarkPurchasePaidModal(state.purchases.find((x) => x.id === b.dataset.markPaidPur))));
    document.querySelectorAll("[data-photo-pur]").forEach((b) => b.addEventListener("click", () => quickUploadPurchasePhotos(state.purchases.find((x) => x.id === b.dataset.photoPur))));
    document.querySelectorAll("[data-edit-pur]").forEach((b) => b.addEventListener("click", () => openDocEditor("purchase", state.purchases.find((x) => x.id === b.dataset.editPur))));
    document.querySelectorAll("[data-cancel-pur]").forEach((b) => b.addEventListener("click", () => {
      const p = state.purchases.find((x) => x.id === b.dataset.cancelPur);
      if (!p || !confirm(`Cancel ${p.purchaseNo}? Added stock & linked payments will be reversed.`)) return;
      const c = { ...p, status: "Cancelled", balanceDue: 0 };
      const cleanPay = DB.cleanupPaymentsForDoc(p.id, DB.getState());
      cleanPay.deletedPaymentIds.forEach((pid) => DB.deleteRecord("payments", pid, `Removed payment tied to cancelled ${p.purchaseNo}`));
      if (cleanPay.updatedPayments.length) DB.batchUpsertRecords("payments", cleanPay.updatedPayments, `Reversed allocation for ${p.purchaseNo}`);
      DB.upsertRecord("purchases", c, `Cancelled ${p.purchaseNo}`, DB.applyStockDeltas(DB.getState().items, DB.computePurchaseStockDeltas(p, c)));
    }));
    document.querySelectorAll("[data-delete-pur]").forEach((b) => b.addEventListener("click", () => {
      const p = state.purchases.find((x) => x.id === b.dataset.deletePur);
      if (!p || !confirm(`Delete ${p.purchaseNo}?`)) return;
      const cleanPay = DB.cleanupPaymentsForDoc(p.id, DB.getState());
      cleanPay.deletedPaymentIds.forEach((pid) => DB.deleteRecord("payments", pid, `Removed payment tied to deleted ${p.purchaseNo}`));
      if (cleanPay.updatedPayments.length) DB.batchUpsertRecords("payments", cleanPay.updatedPayments, `Reversed allocation for deleted ${p.purchaseNo}`);
      DB.deleteRecord("purchases", p.id, `Deleted ${p.purchaseNo}`, DB.applyStockDeltas(DB.getState().items, DB.computePurchaseStockDeltas(p, null)));
    }));

    document.querySelectorAll("[data-open-ledger]").forEach((b) => b.addEventListener("click", () => {
      const kind = b.dataset.lkind;
      const p = (kind === "supplier" ? state.suppliers : state.customers).find((x) => x.id === b.dataset.openLedger);
      if (p) CRM.openPartyLedgerModal(p, kind, crmCtx());
    }));
    document.querySelectorAll("[data-add-pay]").forEach((b) => b.addEventListener("click", () => {
      const kind = b.dataset.lkind;
      const p = (kind === "supplier" ? state.suppliers : state.customers).find((x) => x.id === b.dataset.addPay);
      if (p) CRM.openRecordPaymentModal(p, kind, crmCtx());
    }));
    document.querySelectorAll("[data-doc-party]").forEach((b) => b.addEventListener("click", () => {
      const kind = b.dataset.lkind;
      const p = (kind === "supplier" ? state.suppliers : state.customers).find((x) => x.id === b.dataset.docParty);
      if (p) crmCtx().openDocForParty(kind, p);
    }));
    document.querySelectorAll("[data-edit-party]").forEach((b) => b.addEventListener("click", () => {
      const kind = b.dataset.lkind;
      const p = (kind === "supplier" ? state.suppliers : state.customers).find((x) => x.id === b.dataset.editParty);
      if (p) CRM.openPartyEditor(kind, p, crmCtx());
    }));

    document.querySelectorAll("[data-ledger-pay]").forEach((b) => b.addEventListener("click", () => {
      const kind = b.dataset.lkind;
      const list = groupLedger(kind === "customer" ? state.bills : state.purchases, kind === "customer" ? "customerName" : "supplierName", kind === "customer" ? "customerPhone" : "supplierPhone");
      const g = list.find((x) => x.key === b.dataset.ledgerPay);
      if (g) openLedgerPaymentModal(g, kind);
    }));
    document.querySelectorAll("[data-ledger-wa]").forEach((b) => b.addEventListener("click", () => {
      const kind = b.dataset.lkind;
      const list = groupLedger(kind === "customer" ? state.bills : state.purchases, kind === "customer" ? "customerName" : "supplierName", kind === "customer" ? "customerPhone" : "supplierPhone");
      const g = list.find((x) => x.key === b.dataset.ledgerWa);
      if (!g) return;
      const msg = encodeURIComponent(`Hello ${g.name}, reminder from *POPY ELECTRICALS*: pending balance is *${fmtMoney(g.due)}* across ${g.docs.length} bill(s). Thank you!`);
      const ph = normalizePhoneForWa(g.phone);
      window.open(ph ? `https://wa.me/${ph}?text=${msg}` : `https://wa.me/?text=${msg}`, "_blank", "noopener");
    }));
  }

  function bindEvents(state) {
    const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

    // Dashboard & Hub Navigation
    on("#qaNewBill", "click", () => openDocEditor("bill"));
    on("#qaNewPurchase", "click", () => openDocEditor("purchase"));
    on("#qaNewEst", "click", () => openDocEditor("estimate"));
    on("#qaNewExp", "click", () => openExpenseEditor());
    on("#kpiIncome", "click", () => { activeTab = "reports"; render(); });
    on("#kpiDue", "click", () => { activeTab = "sales"; salesSub = "udhar"; render(); });
    on("#kpiPur", "click", () => { activeTab = "stock"; stockSub = "purchases"; render(); });
    on("#kpiExp", "click", () => { activeTab = "expenses"; render(); });
    on("#goReportsBtn", "click", () => { activeTab = "reports"; render(); });
    on("#goBillsBtn", "click", () => { activeTab = "sales"; salesSub = "bills"; render(); });
    on("#goReorderBtn", "click", () => { activeTab = "stock"; stockSub = "reorder"; render(); });
    on("#customPayLinkBtn", "click", openCustomPaymentLinkModal);
    on("#viewAllCreditBtn", "click", () => { salesSub = "udhar"; render(); });
    document.querySelectorAll("[data-hub]").forEach((tile) => tile.addEventListener("click", () => {
      const target = tile.dataset.hub;
      if (target === "paylink") return openCustomPaymentLinkModal();
      if (target === "bills") { activeTab = "sales"; salesSub = "bills"; }
      else if (target === "estimates") { activeTab = "sales"; salesSub = "estimates"; }
      else if (target === "udhar") { activeTab = "sales"; salesSub = "udhar"; }
      else if (target === "warranty") { activeTab = "sales"; salesSub = "warranty"; }
      else if (target === "purchases") { activeTab = "stock"; stockSub = "purchases"; }
      else if (target === "items") { activeTab = "stock"; stockSub = "items"; }
      else if (target === "suppliers") { activeTab = "stock"; stockSub = "suppliers"; }
      else if (target === "reorder") { activeTab = "stock"; stockSub = "reorder"; }
      render();
    }));

    // Sub-tabs
    document.querySelectorAll("[data-sales-sub]").forEach((b) => b.addEventListener("click", () => { salesSub = b.dataset.salesSub; render(); }));
    document.querySelectorAll("[data-stock-sub]").forEach((b) => b.addEventListener("click", () => { stockSub = b.dataset.stockSub; render(); }));
    document.querySelectorAll("[data-exp-sub]").forEach((b) => b.addEventListener("click", () => { expSub = b.dataset.expSub; render(); }));

    // Sales
    on("#newBillBtn", "click", () => openDocEditor("bill"));
    on("#addItemWarBtn", "click", openAddItemWarrantyModal);
    on("#newEstBtn", "click", () => openDocEditor("estimate"));
    on("#auditLogBtn", "click", openAuditLog);
    on("#billSortSelect", "change", (e) => { billSort = e.target.value; render(); });
    document.querySelectorAll("[data-bill-filter]").forEach((b) => b.addEventListener("click", () => { billFilter = b.dataset.billFilter; render(); }));

    // Non-flickering live search (Bug Fix #7: updates list container only!)
    on("#billSearchInput", "input", (e) => { billSearch = e.target.value; $("#billListWrap").innerHTML = renderBillsListHtml(DB.getState()); bindDynamicListClicks(DB.getState()); });
    on("#estSearchInput", "input", (e) => { estSearch = e.target.value; $("#estListWrap").innerHTML = renderEstListHtml(DB.getState()); bindDynamicListClicks(DB.getState()); });
    on("#addSupplierBtn", "click", () => CRM.openPartyEditor("supplier", null, crmCtx()));
    on("#addCustomerBtn", "click", () => CRM.openPartyEditor("customer", null, crmCtx()));
    document.querySelectorAll("[data-buyer-filter]").forEach((b) => b.addEventListener("click", () => { buyerFilter = b.dataset.buyerFilter; render(); }));
    on("#udharSearchInput", "input", (e) => { udharSearch = e.target.value; $("#udharListWrap").innerHTML = renderPartyDirectoryHtml("customer", DB.getState(), udharSearch); bindDynamicListClicks(DB.getState()); });
    on("#itemSearchInput", "input", (e) => { itemSearch = e.target.value; $("#itemListWrap").innerHTML = renderItemsListHtml(DB.getState()); bindDynamicListClicks(DB.getState()); });
    on("#purSearchInput", "input", (e) => { purSearch = e.target.value; $("#purListWrap").innerHTML = renderPurchasesListHtml(DB.getState()); bindDynamicListClicks(DB.getState()); });
    on("#supSearchInput", "input", (e) => { supSearch = e.target.value; $("#supListWrap").innerHTML = renderPartyDirectoryHtml("supplier", DB.getState(), supSearch); bindDynamicListClicks(DB.getState()); });
    on("#expSearchInput", "input", (e) => { expSearch = e.target.value; if ($("#expListWrap")) { $("#expListWrap").innerHTML = renderExpensesListHtml(DB.getState()); bindDynamicListClicks(DB.getState()); } });
    on("#warSearchInput", "input", (e) => { warSearch = e.target.value; if ($("#warListWrap")) $("#warListWrap").innerHTML = renderWarrantyListHtml(DB.getState()); });

    // Stock
    on("#newItemBtn", "click", () => openItemEditor());
    on("#newPurchaseBtn", "click", () => openDocEditor("purchase"));
    on("#newPurFromReorder", "click", () => openDocEditor("purchase"));
    on("#syncSheetItemsBtn", "click", async () => {
      showToast("Syncing items from Google Sheet…");
      const res = await DB.syncWithSheets();
      showToast(res.ok ? `Synced! ${DB.getState().items.length} items ready.` : res.error || "Sync failed");
    });
    on("#loadStarterBtn", "click", () => {
      DB.batchUpsertRecords("items", CFG.starterItems || [], "Loaded starter electrical items");
      showToast("Starter items loaded in 1 sync!");
    });
    on("#copyReorderBtn", "click", async () => {
      const list = DB.rankLowStockItems(state.items, state.bills, 30);
      const txt = list.map((it) => `${it.name} — Order ${it.suggestedQty} ${it.unit || "pcs"} (Stock: ${it.stock}, Sold 30d: ${it.sold30})`).join("\n");
      try { await navigator.clipboard.writeText(txt); showToast("Reorder list copied!"); } catch (e) { showToast("Copy failed"); }
    });
    document.querySelectorAll("[data-item-cat]").forEach((b) => b.addEventListener("click", () => { itemCategory = b.dataset.itemCat; render(); }));

    // Reports
    document.querySelectorAll("[data-rep-range]").forEach((b) => b.addEventListener("click", () => { reportRange = b.dataset.repRange; render(); }));
    on("#repFrom", "change", (e) => { reportFrom = e.target.value; render(); });
    on("#repTo", "change", (e) => { reportTo = e.target.value; render(); });
    on("#exportReportCsvBtn", "click", () => downloadFile(DB.exportBillsCsv(), `popy-report-${todayStr()}.csv`, "text/csv;charset=utf-8"));

    // Expenses
    on("#newExpenseBtn", "click", () => openExpenseEditor());

    bindDynamicListClicks(state);
  }

  function init() {
    document.querySelectorAll(".nav-btn").forEach((btn) =>
      btn.addEventListener("click", () => {
        const go = btn.dataset.go;
        if (go === "paylink") return openCustomPaymentLinkModal();
        if (go === "settings") return openSettings("business");
        if (go === "estimates") { activeTab = "sales"; salesSub = "estimates"; }
        else if (go === "bills") { activeTab = "sales"; salesSub = "bills"; }
        else if (go === "udhar") { activeTab = "sales"; salesSub = "udhar"; }
        else if (go === "warranty") { activeTab = "sales"; salesSub = "warranty"; }
        else if (go === "items") { activeTab = "stock"; stockSub = "items"; }
        else if (go === "purchases") { activeTab = "stock"; stockSub = "purchases"; }
        else if (go === "suppliers") { activeTab = "stock"; stockSub = "suppliers"; }
        else if (go === "reorder") { activeTab = "stock"; stockSub = "reorder"; }
        else if (btn.dataset.tab) activeTab = btn.dataset.tab;
        render();
      })
    );
    applyTheme(getCurrentTheme());
    $("#themeToggleBtn").addEventListener("click", () => {
      applyTheme(getCurrentTheme() === "dark" ? "light" : "dark");
    });
    $("#settingsBtn").addEventListener("click", () => openSettings("business"));
    $("#statusPill").addEventListener("click", openSyncHealthModal);
    $("#refreshBtn").addEventListener("click", async () => {
      showToast("Syncing…");
      const res = await DB.refreshAll({ force: true });
      if (res && res.offline) showToast("Offline — showing saved local data.");
      else if (res && res.ok) showToast("Synced with Firebase & Google Sheets!");
      else showToast((res && res.error) || "Sync finished with warnings.");
    });
    $("#installBtn").addEventListener("click", async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        updateInstallButton();
      } else if (isIos()) {
        openModal("Install on iPhone / iPad", `<p>1. Tap <b>Share</b> in Safari.<br/>2. Tap <b>Add to Home Screen</b>.<br/>3. Tap <b>Add</b>.</p>`);
      }
    });

    window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstallPrompt = e; updateInstallButton(); });
    window.addEventListener("appinstalled", updateInstallButton);
    updateInstallButton();

    if ("serviceWorker" in navigator) {
      let reloading = false;
      const hadController = Boolean(navigator.serviceWorker.controller);
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (hadController && !reloading) { reloading = true; window.location.reload(); }
      });
      navigator.serviceWorker.register("./sw.js").then((reg) => {
        reg.update().catch(() => {});
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            reg.update().catch(() => {});
            if (unlockedSession) DB.refreshAll({ silentIfNoPin: true });
          }
        });
      }).catch(() => {});
    }

    // Live Firestore onSnapshot handles real-time sync automatically; manual Refresh button handles on-demand Sheets pull.

    DB.onNeedsGsPin(() => { if (unlockedSession) maybePromptGsPin(); });
    DB.onAuthChange(() => {
      const overlay = $("#gateOverlay");
      if (!unlockedSession || (overlay && !overlay.classList.contains("hidden"))) {
        showGate();
      }
    });
    DB.subscribe(() => {
      if (!unlockedSession) return updateHeaderStatus();
      const ae = document.activeElement;
      const typing = ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.tagName === "SELECT") && $("#appMain").contains(ae);
      if (typing) updateHeaderStatus();
      else render();
    });
    DB.initFirebase();
    showGate();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
