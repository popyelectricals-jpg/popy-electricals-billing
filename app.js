/**
 * POPY ELECTRICALS — Mobile-First Billing, Estimate, Inventory & Expense PWA
 */
(function () {
  "use strict";

  const DB = window.POPY_DB;
  const CFG = window.POPY_CONFIG || {};

  let activeTab = "dashboard";
  let billSearch = "";
  let billFilter = "all";
  let billSort = "newest";
  let estSearch = "";
  let itemSearch = "";
  let itemCategory = "All";
  let expenseSearch = "";
  let deferredInstallPrompt = null;
  let unlockedSession = sessionStorage.getItem("popy_unlocked") === "1";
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
  const todayStr = () => new Date().toISOString().slice(0, 10);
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
    URL.revokeObjectURL(url);
  }

  function isStandalone() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function isIos() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent);
  }

  function updateInstallButton() {
    const btn = $("#installBtn");
    if (!btn) return;
    if (isStandalone()) {
      btn.classList.add("hidden");
    } else if (deferredInstallPrompt || isIos()) {
      btn.classList.remove("hidden");
    }
  }

  function nextNumber(collection, prefix, field) {
    const list = DB.getState()[collection] || [];
    let maxNum = 0;
    const re = new RegExp("(\\d+)$");
    list.forEach((r) => {
      const m = String(r[field] || "").match(re);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    });
    return prefix + "-" + String(maxNum + 1).padStart(3, "0");
  }

  function getPhoneCounts(bills) {
    const map = {};
    bills.forEach((b) => {
      const digits = String(b.customerPhone || "").replace(/\D/g, "").slice(-10);
      if (digits.length >= 10 && b.status !== "Cancelled") {
        map[digits] = (map[digits] || 0) + 1;
      }
    });
    return map;
  }

  function normalizePhoneForWa(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.length === 10) return "91" + digits;
    return digits;
  }

  function computeBillTotals(lines, discountType, discountValue, taxEnabled, gstRate, paidAmount) {
    const subtotal = Math.round(
      lines.reduce((sum, l) => sum + Number(l.qty || 0) * Number(l.price || 0), 0) * 100
    ) / 100;
    const dVal = Math.max(0, Number(discountValue || 0));
    const discountAmount = Math.min(
      subtotal,
      Math.round((discountType === "percent" ? (subtotal * dVal) / 100 : dVal) * 100) / 100
    );
    const taxable = Math.max(0, subtotal - discountAmount);
    const rate = taxEnabled ? Math.max(0, Number(gstRate || 0)) : 0;
    const taxTotal = Math.round(((taxable * rate) / 100) * 100) / 100;
    const cgst = Math.round((taxTotal / 2) * 100) / 100;
    const sgst = Math.round((taxTotal - cgst) * 100) / 100;
    const total = Math.round((taxable + taxTotal) * 100) / 100;
    const paid = Math.max(0, Number(paidAmount || 0));
    const balanceDue = Math.max(0, Math.round((total - paid) * 100) / 100);
    return { subtotal, discountAmount, taxable, gstRate: rate, cgst, sgst, total, paidAmount: paid, balanceDue };
  }

  function billStatusBadge(b) {
    if (b.status === "Cancelled") return '<span class="badge cancelled">Cancelled</span>';
    const due = Number(b.balanceDue || 0);
    const paid = Number(b.paidAmount || 0);
    if (due <= 0 && Number(b.total || 0) > 0) return '<span class="badge paid">Paid</span>';
    if (paid > 0 && due > 0) return '<span class="badge partial">Partial</span>';
    return '<span class="badge unpaid">Unpaid</span>';
  }

  function updateHeaderStatus() {
    const status = DB.getStatus();
    const state = DB.getState();
    $("#headerBrandName").textContent = (state.settings && state.settings.businessName) || "POPY ELECTRICALS";

    const pill = $("#statusPill");
    if (!status.online) {
      pill.className = "status-pill offline";
      pill.textContent = "● Offline (Saved)";
    } else if (status.syncing) {
      pill.className = "status-pill";
      pill.textContent = "↻ Syncing…";
    } else if (status.firebaseConnected && status.sheetsConnected) {
      pill.className = "status-pill ok";
      pill.textContent = "● Synced (2 Clouds)";
    } else if (status.firebaseConnected || status.sheetsConnected) {
      pill.className = "status-pill ok";
      pill.textContent = status.firebaseConnected ? "● Cloud Live" : "● Sheet Live";
    } else {
      pill.className = "status-pill";
      pill.textContent = "● Saved Locally";
    }
  }

  // ---------- Gate (Firebase Email/Password + Device Lock PIN) ----------
  function showGate() {
    const overlay = $("#gateOverlay");
    const hasPin = Boolean(DB.getEffectivePinHash());
    const lock = DB.getLockoutInfo();
    const status = DB.getStatus();

    overlay.classList.remove("hidden");

    // Step 1: Firebase Email/Password sign-in (optional offline skip if already has local data)
    const userEmail = status.userEmail;
    const isLocked = lock.remainingSeconds > 0;

    overlay.innerHTML = `
      <div class="gate-card">
        <img src="logo.png" alt="POPY ELECTRICALS" class="gate-logo" />
        <h1 class="gate-title">POPY ELECTRICALS</h1>
        <p class="gate-sub">Opposite PKSHSS Kanjiramkulam · Pin 695524</p>

        <div id="pinSection">
          ${
            hasPin
              ? `
                <div class="field">
                  <label for="gatePinInput">Device Lock PIN</label>
                  <input id="gatePinInput" class="input" type="password" inputmode="numeric" placeholder="Enter PIN" ${isLocked ? "disabled" : ""} />
                </div>
                <div id="gateErr" class="err-text">${isLocked ? "Locked for " + lock.remainingSeconds + "s after wrong attempts." : ""}</div>
                <button id="gateUnlockBtn" class="btn btn-primary" style="width:100%" type="button" ${isLocked ? "disabled" : ""}>Unlock Counter</button>
              `
              : `
                <div class="field">
                  <label for="newPinInput">Set Device Lock PIN (optional quick lock)</label>
                  <input id="newPinInput" class="input" type="password" inputmode="numeric" placeholder="Choose 4–8 digit PIN" />
                </div>
                <button id="setPinBtn" class="btn btn-primary" style="width:100%;margin-bottom:8px" type="button">Save PIN & Enter</button>
                <button id="skipPinBtn" class="btn btn-secondary" style="width:100%" type="button">Continue Without PIN</button>
              `
          }
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:16px 0" />

        ${
          userEmail
            ? `<div class="muted" style="margin-bottom:8px">Signed in as <b>${esc(userEmail)}</b></div>
               <button id="gateSignOutBtn" class="btn btn-danger btn-sm" type="button">Sign Out</button>`
            : `<details>
                 <summary class="muted" style="cursor:pointer;font-weight:700">Cloud Login (Firebase Email/Password)</summary>
                 <div class="field" style="margin-top:10px">
                   <label for="gateEmail">Authorized Email</label>
                   <input id="gateEmail" class="input" type="email" placeholder="staff@email.com" />
                 </div>
                 <div class="field">
                   <label for="gatePass">Password</label>
                   <input id="gatePass" class="input" type="password" placeholder="Password" />
                 </div>
                 <div id="fbLoginErr" class="err-text"></div>
                 <button id="gateFbLoginBtn" class="btn btn-navy" style="width:100%" type="button">Sign In to Cloud</button>
               </details>`
        }
      </div>
    `;

    clearInterval(lockoutTimer);
    if (isLocked) {
      lockoutTimer = setInterval(() => {
        const l = DB.getLockoutInfo();
        const err = $("#gateErr");
        if (l.remainingSeconds <= 0) {
          clearInterval(lockoutTimer);
          showGate();
        } else if (err) {
          err.textContent = `Locked for ${l.remainingSeconds}s after wrong attempts.`;
        }
      }, 1000);
    }

    const unlockBtn = $("#gateUnlockBtn");
    if (unlockBtn) {
      const doUnlock = async () => {
        const pin = $("#gatePinInput").value;
        const res = await DB.verifyDevicePin(pin);
        if (res.ok) {
          DB.clearLockout();
          unlockedSession = true;
          sessionStorage.setItem("popy_unlocked", "1");
          overlay.classList.add("hidden");
          render();
          maybePromptGsPin();
        } else {
          const fail = DB.recordFailedPinAttempt();
          if (fail.signOutRecommended) await DB.signOutUser();
          $("#gateErr").textContent = fail.locked
            ? `Too many wrong tries. Locked for ${fail.lockoutSeconds}s.`
            : `Wrong PIN (${fail.remaining} attempts left).`;
          if (fail.locked) showGate();
        }
      };
      unlockBtn.addEventListener("click", doUnlock);
      $("#gatePinInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") doUnlock();
      });
    }

    const setPinBtn = $("#setPinBtn");
    if (setPinBtn) {
      setPinBtn.addEventListener("click", async () => {
        const val = $("#newPinInput").value.trim();
        if (val.length < 4) {
          showToast("Enter at least 4 digits/characters");
          return;
        }
        await DB.setLocalDevicePin(val);
        unlockedSession = true;
        sessionStorage.setItem("popy_unlocked", "1");
        overlay.classList.add("hidden");
        showToast("Device lock PIN saved (salted SHA-256 hash).");
        render();
        maybePromptGsPin();
      });
    }

    const skipPinBtn = $("#skipPinBtn");
    if (skipPinBtn) {
      skipPinBtn.addEventListener("click", () => {
        unlockedSession = true;
        sessionStorage.setItem("popy_unlocked", "1");
        overlay.classList.add("hidden");
        render();
        maybePromptGsPin();
      });
    }

    const fbLoginBtn = $("#gateFbLoginBtn");
    if (fbLoginBtn) {
      fbLoginBtn.addEventListener("click", async () => {
        const email = $("#gateEmail").value.trim();
        const pass = $("#gatePass").value;
        const err = $("#fbLoginErr");
        err.textContent = "";
        try {
          fbLoginBtn.disabled = true;
          fbLoginBtn.textContent = "Signing in…";
          await DB.signInEmailPassword(email, pass);
          showToast("Signed in to Firebase Cloud!");
          showGate();
        } catch (e) {
          err.textContent =
            e && e.code === "auth/too-many-requests"
              ? "Too many failed attempts. Account temporarily blocked by Firebase."
              : (e && e.message) || "Sign-in failed.";
        } finally {
          fbLoginBtn.disabled = false;
          fbLoginBtn.textContent = "Sign In to Cloud";
        }
      });
    }

    const signOutBtn = $("#gateSignOutBtn");
    if (signOutBtn) {
      signOutBtn.addEventListener("click", async () => {
        await DB.signOutUser();
        showToast("Signed out.");
        showGate();
      });
    }
  }

  function maybePromptGsPin() {
    if (!DB.getSheetsUrl() || DB.getGsPin() || gsPinPromptOpen) return;
    gsPinPromptOpen = true;
    openModal(
      "Google Sheets Sync PIN",
      `
        <p class="muted" style="margin-top:0">This device is unlocked, but needs the <b>TEAM_PIN</b> once to sync automatically with your Google Sheet backup.</p>
        <div class="field">
          <label for="gsPinPromptInput">TEAM_PIN (from Apps Script Properties)</label>
          <input id="gsPinPromptInput" class="input" type="password" placeholder="Enter TEAM_PIN" />
        </div>
        <div class="row-2">
          <button id="gsPinSkipBtn" class="btn btn-secondary" type="button">Later</button>
          <button id="gsPinSaveBtn" class="btn btn-primary" type="button">Save & Sync</button>
        </div>
      `,
      () => {
        gsPinPromptOpen = false;
      }
    );
    $("#gsPinSkipBtn").addEventListener("click", closeModal);
    $("#gsPinSaveBtn").addEventListener("click", async () => {
      const pin = $("#gsPinPromptInput").value.trim();
      if (!pin) return showToast("Enter TEAM_PIN");
      DB.setGsPin(pin);
      closeModal();
      const res = await DB.syncWithSheets();
      showToast(res.ok ? "Synced with Google Sheets!" : res.error || "Sheets sync failed");
    });
  }

  // ---------- Modal Helper ----------
  function openModal(title, bodyHtml, onClose) {
    const root = $("#modalRoot");
    root.innerHTML = `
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
    $("#modalCloseBtn").addEventListener("click", closeModal);
    $("#modalBackdrop").addEventListener("click", (e) => {
      if (e.target.id === "modalBackdrop") closeModal();
    });
  }

  function closeModal() {
    $("#modalRoot").innerHTML = "";
    if (openModal._onClose) {
      const fn = openModal._onClose;
      openModal._onClose = null;
      fn();
    }
  }

  // ---------- Views ----------
  function renderDashboard(state) {
    const activeBills = state.bills.filter((b) => b.status !== "Cancelled");
    const totalIncome = activeBills.reduce((s, b) => s + Number(b.paidAmount || 0), 0);
    const totalBilled = activeBills.reduce((s, b) => s + Number(b.total || 0), 0);
    const totalReceivables = activeBills.reduce((s, b) => s + Number(b.balanceDue || 0), 0);
    const totalExpenses = state.expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
    const netProfit = totalIncome - totalExpenses;
    const cashCollected = activeBills
      .filter((b) => b.paymentMethod === "Cash")
      .reduce((s, b) => s + Number(b.paidAmount || 0), 0);
    const upiCollected = activeBills
      .filter((b) => b.paymentMethod === "UPI")
      .reduce((s, b) => s + Number(b.paidAmount || 0), 0);
    const lowStockItems = state.items.filter((i) => Number(i.stock || 0) <= Number(i.lowStock || 0));

    return `
      <div class="quick-actions">
        <button class="btn btn-primary" id="qaNewBill" type="button">+ Bill</button>
        <button class="btn btn-navy" id="qaNewEst" type="button">+ Estimate</button>
        <button class="btn btn-secondary" id="qaNewExp" type="button">+ Expense</button>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card income">
          <div class="kpi-label">Total Income (Collected)</div>
          <div class="kpi-value">${fmtMoney(totalIncome)}</div>
          <div class="muted">Billed: ${fmtMoney(totalBilled)}</div>
        </div>
        <div class="kpi-card expense">
          <div class="kpi-label">Total Expenses</div>
          <div class="kpi-value">${fmtMoney(totalExpenses)}</div>
          <div class="muted">${state.expenses.length} entries</div>
        </div>
        <div class="kpi-card accent">
          <div class="kpi-label">Orders / Bills</div>
          <div class="kpi-value">${activeBills.length}</div>
          <div class="muted">${state.estimates.length} estimates</div>
        </div>
        <div class="kpi-card due">
          <div class="kpi-label">Total Receivables (Due)</div>
          <div class="kpi-value">${fmtMoney(totalReceivables)}</div>
          <div class="muted">Net Cash: ${fmtMoney(netProfit)}</div>
        </div>
      </div>

      <div class="card">
        <div class="section-head" style="margin-bottom:8px">
          <h2 style="font-size:15px">Payment Summary</h2>
        </div>
        <div class="summary-row">
          <div class="mini-stat">
            <div class="lbl">Cash</div>
            <div class="val" style="color:#4ade80">${fmtMoney(cashCollected)}</div>
          </div>
          <div class="mini-stat">
            <div class="lbl">UPI</div>
            <div class="val" style="color:#60a5fa">${fmtMoney(upiCollected)}</div>
          </div>
          <div class="mini-stat">
            <div class="lbl">Balance Due</div>
            <div class="val" style="color:#fbbf24">${fmtMoney(totalReceivables)}</div>
          </div>
        </div>
      </div>

      ${
        lowStockItems.length
          ? `<div class="card">
               <div class="section-head" style="margin-bottom:8px">
                 <h2 style="font-size:15px">⚠ Low Stock (${lowStockItems.length})</h2>
                 <button class="btn btn-secondary btn-sm" id="viewLowStockBtn" type="button">Manage Items</button>
               </div>
               <div style="display:flex;flex-wrap:wrap;gap:6px">
                 ${lowStockItems
                   .slice(0, 8)
                   .map(
                     (it) =>
                       `<span class="badge low">${esc(it.name)}: ${it.stock} ${esc(it.unit || "pcs")}</span>`
                   )
                   .join("")}
               </div>
             </div>`
          : ""
      }

      <div class="card">
        <div class="section-head" style="margin-bottom:8px">
          <h2 style="font-size:15px">Recent Bills</h2>
          <button class="btn btn-secondary btn-sm" id="seeAllBillsBtn" type="button">View All</button>
        </div>
        ${
          activeBills.length
            ? activeBills
                .slice(0, 4)
                .map(
                  (b) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)">
                    <div>
                      <div style="font-weight:700">${esc(b.billNo)} · ${esc(b.customerName || "Walk-in")}</div>
                      <div class="muted">${esc(b.date || "")} · ${billStatusBadge(b)}</div>
                    </div>
                    <div style="text-align:right;font-weight:800">${fmtMoney(b.total)}</div>
                  </div>`
                )
                .join("")
            : `<div class="muted">No bills yet. Tap <b>+ Bill</b> to create your first invoice.</div>`
        }
      </div>
    `;
  }

  function renderBills(state) {
    const phoneCounts = getPhoneCounts(state.bills);
    const q = billSearch.trim().toLowerCase();
    let list = state.bills.filter((b) => {
      if (billFilter === "unpaid" && (b.status === "Cancelled" || b.balanceDue <= 0 || b.paidAmount > 0)) return false;
      if (billFilter === "partial" && (b.status === "Cancelled" || !(b.paidAmount > 0 && b.balanceDue > 0))) return false;
      if (billFilter === "paid" && (b.status === "Cancelled" || b.balanceDue > 0)) return false;
      if (billFilter === "cash" && b.paymentMethod !== "Cash") return false;
      if (billFilter === "upi" && b.paymentMethod !== "UPI") return false;
      if (billFilter === "cancelled" && b.status !== "Cancelled") return false;
      if (!q) return true;
      return (
        String(b.billNo || "").toLowerCase().includes(q) ||
        String(b.customerName || "").toLowerCase().includes(q) ||
        String(b.customerPhone || "").toLowerCase().includes(q)
      );
    });

    if (billSort === "highest") list.sort((a, b) => Number(b.total || 0) - Number(a.total || 0));
    else if (billSort === "due") list.sort((a, b) => Number(b.balanceDue || 0) - Number(a.balanceDue || 0));
    else if (billSort === "oldest") list.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    else list.sort((a, b) => DB.parseTs(b.updatedAt || b.date) - DB.parseTs(a.updatedAt || a.date));

    const chips = [
      ["all", "All"],
      ["unpaid", "Unpaid"],
      ["partial", "Partial"],
      ["paid", "Paid"],
      ["cash", "Cash"],
      ["upi", "UPI"],
      ["cancelled", "Cancelled"],
    ];

    return `
      <div class="section-head">
        <h2>Bills (${list.length})</h2>
        <div style="display:flex;gap:6px">
          <button class="btn btn-secondary btn-sm" id="auditLogBtn" type="button">Log</button>
          <button class="btn btn-primary btn-sm" id="newBillBtn" type="button">+ New Bill</button>
        </div>
      </div>

      <div class="search-bar">
        <input id="billSearchInput" class="input" placeholder="Search bill #, name, or phone…" value="${esc(billSearch)}" />
        <select id="billSortSelect" class="select" style="width:118px;flex-shrink:0">
          <option value="newest" ${billSort === "newest" ? "selected" : ""}>Newest</option>
          <option value="due" ${billSort === "due" ? "selected" : ""}>Due High</option>
          <option value="highest" ${billSort === "highest" ? "selected" : ""}>Amt High</option>
          <option value="oldest" ${billSort === "oldest" ? "selected" : ""}>Oldest</option>
        </select>
      </div>

      <div class="chips">
        ${chips
          .map(
            ([k, lbl]) =>
              `<button class="chip ${billFilter === k ? "active" : ""}" data-bill-filter="${k}" type="button">${lbl}</button>`
          )
          .join("")}
      </div>

      ${
        list.length
          ? list
              .map((b) => {
                const digits = String(b.customerPhone || "").replace(/\D/g, "").slice(-10);
                const isDup = digits.length >= 10 && phoneCounts[digits] > 1 && b.status !== "Cancelled";
                return `
                  <div class="rec-card ${b.status === "Cancelled" ? "cancelled" : ""}">
                    <div class="rec-top">
                      <div>
                        <div class="rec-title">${esc(b.billNo)} · ${esc(b.customerName || "Walk-in")}</div>
                        <div class="rec-meta">${esc(b.date || "")} ${b.customerPhone ? "· " + esc(b.customerPhone) : ""}</div>
                        <div style="margin-top:5px">
                          ${billStatusBadge(b)}
                          <span class="badge info">${esc(b.paymentMethod || "Unpaid")}</span>
                          ${isDup ? `<span class="badge dup">Repeat # (${phoneCounts[digits]})</span>` : ""}
                        </div>
                      </div>
                      <div class="rec-amount">
                        <div class="total">${fmtMoney(b.total)}</div>
                        ${b.balanceDue > 0 && b.status !== "Cancelled" ? `<div class="due">Due: ${fmtMoney(b.balanceDue)}</div>` : ""}
                      </div>
                    </div>
                    <div class="muted">${(b.items || []).length} item(s)${b.taxEnabled ? ` · GST ${b.gstRate}%` : ""}${b.note ? ` · "${esc(b.note.slice(0, 40))}"` : ""}</div>
                    <div class="rec-actions">
                      ${b.customerPhone ? `<a class="btn btn-secondary btn-sm" href="tel:${esc(b.customerPhone)}">Call</a>` : ""}
                      <button class="btn btn-ok btn-sm" data-wa-bill="${esc(b.id)}" type="button">WhatsApp</button>
                      <button class="btn btn-secondary btn-sm" data-print-bill="${esc(b.id)}" type="button">Print</button>
                      <button class="btn btn-secondary btn-sm" data-edit-bill="${esc(b.id)}" type="button">Edit</button>
                      ${
                        b.status !== "Cancelled"
                          ? `<button class="btn btn-danger btn-sm" data-cancel-bill="${esc(b.id)}" type="button">Cancel</button>`
                          : `<button class="btn btn-danger btn-sm" data-delete-bill="${esc(b.id)}" type="button">Delete</button>`
                      }
                    </div>
                  </div>
                `;
              })
              .join("")
          : `<div class="empty-state">No bills match your filter.</div>`
      }
    `;
  }

  function renderEstimates(state) {
    const q = estSearch.trim().toLowerCase();
    const list = state.estimates.filter((e) => {
      if (!q) return true;
      return (
        String(e.estimateNo || "").toLowerCase().includes(q) ||
        String(e.customerName || "").toLowerCase().includes(q) ||
        String(e.customerPhone || "").toLowerCase().includes(q)
      );
    });

    return `
      <div class="section-head">
        <h2>Estimates (${list.length})</h2>
        <button class="btn btn-primary btn-sm" id="newEstBtn" type="button">+ New Estimate</button>
      </div>
      <div class="search-bar">
        <input id="estSearchInput" class="input" placeholder="Search estimate #, name, or phone…" value="${esc(estSearch)}" />
      </div>
      ${
        list.length
          ? list
              .map(
                (e) => `
                <div class="rec-card">
                  <div class="rec-top">
                    <div>
                      <div class="rec-title">${esc(e.estimateNo)} · ${esc(e.customerName || "Customer")}</div>
                      <div class="rec-meta">${esc(e.date || "")} ${e.customerPhone ? "· " + esc(e.customerPhone) : ""}</div>
                      <div style="margin-top:5px">
                        ${e.convertedBillId ? `<span class="badge paid">Converted to Bill</span>` : `<span class="badge info">Estimate (No Stock Deducted)</span>`}
                      </div>
                    </div>
                    <div class="rec-amount">
                      <div class="total">${fmtMoney(e.total)}</div>
                    </div>
                  </div>
                  <div class="rec-actions">
                    ${
                      !e.convertedBillId
                        ? `<button class="btn btn-primary btn-sm" data-convert-est="${esc(e.id)}" type="button">Convert → Bill</button>`
                        : ""
                    }
                    <button class="btn btn-ok btn-sm" data-wa-est="${esc(e.id)}" type="button">WhatsApp</button>
                    <button class="btn btn-secondary btn-sm" data-print-est="${esc(e.id)}" type="button">Print</button>
                    <button class="btn btn-secondary btn-sm" data-edit-est="${esc(e.id)}" type="button">Edit</button>
                    <button class="btn btn-danger btn-sm" data-delete-est="${esc(e.id)}" type="button">Delete</button>
                  </div>
                </div>`
              )
              .join("")
          : `<div class="empty-state">No estimates yet. Estimates don't deduct stock until converted to a Bill.</div>`
      }
    `;
  }

  function renderItems(state) {
    const categories = ["All", ...new Set(state.items.map((i) => i.category || "General"))];
    const q = itemSearch.trim().toLowerCase();
    const list = state.items.filter((i) => {
      if (itemCategory !== "All" && (i.category || "General") !== itemCategory) return false;
      if (!q) return true;
      return (
        String(i.name || "").toLowerCase().includes(q) ||
        String(i.sku || "").toLowerCase().includes(q) ||
        String(i.category || "").toLowerCase().includes(q)
      );
    });

    return `
      <div class="section-head">
        <h2>Items (${state.items.length})</h2>
        <div style="display:flex;gap:6px">
          ${!state.items.length ? `<button class="btn btn-secondary btn-sm" id="loadStarterBtn" type="button">Load Starters</button>` : ""}
          <button class="btn btn-primary btn-sm" id="newItemBtn" type="button">+ Add Item</button>
        </div>
      </div>

      <div class="search-bar">
        <input id="itemSearchInput" class="input" placeholder="Search item name, SKU, or category…" value="${esc(itemSearch)}" />
      </div>

      <div class="chips">
        ${categories
          .map(
            (cat) =>
              `<button class="chip ${itemCategory === cat ? "active" : ""}" data-item-cat="${esc(cat)}" type="button">${esc(cat)}</button>`
          )
          .join("")}
      </div>

      ${
        list.length
          ? list
              .map((it) => {
                const isLow = Number(it.stock || 0) <= Number(it.lowStock || 0);
                return `
                  <div class="rec-card">
                    <div class="rec-top">
                      <div>
                        <div class="rec-title">${esc(it.name)}</div>
                        <div class="rec-meta">${esc(it.sku || "No SKU")} · ${esc(it.category || "General")} · Unit: ${esc(it.unit || "pcs")}</div>
                        <div style="margin-top:5px">
                          <span class="badge ${isLow ? "low" : "paid"}">Stock: ${it.stock} ${esc(it.unit || "pcs")}</span>
                          ${it.gstRate ? `<span class="badge info">GST ${it.gstRate}%</span>` : ""}
                        </div>
                      </div>
                      <div class="rec-amount">
                        <div class="total" style="color:#ff9c5c">${fmtMoney(it.price)}</div>
                        <div class="muted" style="text-decoration:line-through">MRP ${fmtMoney(it.mrp)}</div>
                      </div>
                    </div>
                    <div class="rec-actions">
                      <button class="btn btn-secondary btn-sm" data-stock-adj="${esc(it.id)}" data-delta="-1" type="button">-1</button>
                      <button class="btn btn-secondary btn-sm" data-stock-adj="${esc(it.id)}" data-delta="1" type="button">+1</button>
                      <button class="btn btn-secondary btn-sm" data-stock-adj="${esc(it.id)}" data-delta="10" type="button">+10</button>
                      <button class="btn btn-secondary btn-sm" data-edit-item="${esc(it.id)}" type="button">Edit</button>
                      <button class="btn btn-danger btn-sm" data-delete-item="${esc(it.id)}" type="button">Delete</button>
                    </div>
                  </div>
                `;
              })
              .join("")
          : `<div class="empty-state">No items yet. Tap <b>+ Add Item</b> or <b>Load Starters</b> to begin.</div>`
      }
    `;
  }

  function renderExpenses(state) {
    const q = expenseSearch.trim().toLowerCase();
    const list = state.expenses.filter((e) => {
      if (!q) return true;
      return (
        String(e.title || "").toLowerCase().includes(q) ||
        String(e.category || "").toLowerCase().includes(q) ||
        String(e.note || "").toLowerCase().includes(q)
      );
    });
    const total = list.reduce((s, e) => s + Number(e.amount || 0), 0);

    return `
      <div class="section-head">
        <h2>Expenses (${list.length})</h2>
        <button class="btn btn-primary btn-sm" id="newExpenseBtn" type="button">+ Add Expense</button>
      </div>
      <div class="card" style="display:flex;justify-content:space-between;align-items:center">
        <span class="muted">Total Shown</span>
        <span style="font-size:20px;font-weight:800;color:#fb7185">${fmtMoney(total)}</span>
      </div>
      <div class="search-bar">
        <input id="expSearchInput" class="input" placeholder="Search expense title or category…" value="${esc(expenseSearch)}" />
      </div>
      ${
        list.length
          ? list
              .map(
                (e) => `
                <div class="rec-card">
                  <div class="rec-top">
                    <div>
                      <div class="rec-title">${esc(e.title)}</div>
                      <div class="rec-meta">${esc(e.date || "")} · ${esc(e.category || "General")} · ${esc(e.paymentMethod || "Cash")}</div>
                      ${e.note ? `<div class="muted">${esc(e.note)}</div>` : ""}
                    </div>
                    <div class="rec-amount">
                      <div class="total" style="color:#fb7185">${fmtMoney(e.amount)}</div>
                    </div>
                  </div>
                  <div class="rec-actions">
                    <button class="btn btn-secondary btn-sm" data-edit-exp="${esc(e.id)}" type="button">Edit</button>
                    <button class="btn btn-danger btn-sm" data-delete-exp="${esc(e.id)}" type="button">Delete</button>
                  </div>
                </div>`
              )
              .join("")
          : `<div class="empty-state">No expenses logged yet.</div>`
      }
    `;
  }

  // ---------- Bill / Estimate Composer ----------
  function openDocEditor(type, existingDoc) {
    const isBill = type === "bill";
    const state = DB.getState();
    const settings = state.settings || {};
    const doc = existingDoc
      ? JSON.parse(JSON.stringify(existingDoc))
      : {
          id: genId(isBill ? "bill" : "est"),
          [isBill ? "billNo" : "estimateNo"]: nextNumber(
            isBill ? "bills" : "estimates",
            isBill ? settings.billPrefix || "PE" : settings.estimatePrefix || "EST",
            isBill ? "billNo" : "estimateNo"
          ),
          date: todayStr(),
          customerName: "",
          customerPhone: "",
          items: [],
          discountType: "flat",
          discountValue: 0,
          taxEnabled: Boolean(settings.taxEnabled),
          gstRate: Number(settings.gstRate || 18),
          paidAmount: 0,
          paymentMethod: "Cash",
          status: "Active",
          note: settings.defaultNote || "",
        };

    const renderBody = () => {
      const t = computeBillTotals(
        doc.items,
        doc.discountType,
        doc.discountValue,
        doc.taxEnabled,
        doc.gstRate,
        doc.paidAmount
      );

      openModal(
        `${existingDoc ? "Edit" : "New"} ${isBill ? "Bill" : "Estimate"} — ${isBill ? doc.billNo : doc.estimateNo}`,
        `
          <div class="row-2">
            <div class="field">
              <label>Date</label>
              <input id="docDate" class="input" type="date" value="${esc(doc.date)}" />
            </div>
            <div class="field">
              <label>Number</label>
              <input id="docNo" class="input" value="${esc(isBill ? doc.billNo : doc.estimateNo)}" />
            </div>
          </div>
          <div class="row-2">
            <div class="field">
              <label>Customer Name</label>
              <input id="docCustName" class="input" placeholder="e.g. Rajesh" value="${esc(doc.customerName)}" />
            </div>
            <div class="field">
              <label>Phone (optional)</label>
              <input id="docCustPhone" class="input" type="tel" inputmode="tel" placeholder="10-digit mobile" value="${esc(doc.customerPhone)}" />
            </div>
          </div>

          <div class="picker-wrap">
            <label style="display:block;font-size:12px;font-weight:600;color:var(--muted);margin-bottom:5px">Search & Select Item (Auto-fills MRP, Price & Stock)</label>
            <input id="docItemSearch" class="input" placeholder="Type item name or SKU to pick…" autocomplete="off" />
            <div id="docItemDropdown" class="picker-dropdown hidden"></div>
          </div>
          <button id="addCustomLineBtn" class="btn btn-secondary btn-sm" style="margin-bottom:10px" type="button">+ Add Custom One-off Item</button>

          <div id="docLinesWrap">
            ${
              doc.items.length
                ? doc.items
                    .map(
                      (l, idx) => `
                      <div class="line-card" data-line-idx="${idx}">
                        <div class="line-head">
                          <input class="input" style="min-height:36px;font-weight:700" data-lf="name" value="${esc(l.name)}" placeholder="Item name" />
                          <button class="btn btn-danger btn-sm" data-rm-line="${idx}" type="button">✕</button>
                        </div>
                        <div class="row-3">
                          <div>
                            <label class="muted">Qty (${esc(l.unit || "pcs")})</label>
                            <input class="input" style="min-height:36px" type="number" step="any" data-lf="qty" value="${l.qty}" />
                          </div>
                          <div>
                            <label class="muted">MRP (₹)</label>
                            <input class="input" style="min-height:36px" type="number" step="any" data-lf="mrp" value="${l.mrp || 0}" />
                          </div>
                          <div>
                            <label class="muted">Price (₹)</label>
                            <input class="input" style="min-height:36px" type="number" step="any" data-lf="price" value="${l.price || 0}" />
                          </div>
                        </div>
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px">
                          <span class="muted">${l.itemId && isBill ? "Stock auto-deducts on save" : "Custom / Estimate item"}</span>
                          <span style="font-weight:800">${fmtMoney(Number(l.qty || 0) * Number(l.price || 0))}</span>
                        </div>
                      </div>`
                    )
                    .join("")
                : `<div class="muted" style="padding:10px 0">Search above to pick items or add a custom row.</div>`
            }
          </div>

          <div class="row-2" style="margin-top:10px">
            <div class="field">
              <label>Discount Type</label>
              <select id="docDiscType" class="select">
                <option value="flat" ${doc.discountType === "flat" ? "selected" : ""}>Flat (₹)</option>
                <option value="percent" ${doc.discountType === "percent" ? "selected" : ""}>Percent (%)</option>
              </select>
            </div>
            <div class="field">
              <label>Discount Value</label>
              <input id="docDiscVal" class="input" type="number" step="any" value="${doc.discountValue}" />
            </div>
          </div>

          <div class="switch-row">
            <div>
              <div style="font-weight:700;font-size:13px">Apply GST (CGST + SGST)</div>
              <div class="muted">Splits equally into CGST & SGST</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <input id="docTaxRate" class="input" style="width:68px;min-height:36px" type="number" step="any" value="${doc.gstRate}" />
              <input id="docTaxToggle" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${doc.taxEnabled ? "checked" : ""} />
            </div>
          </div>

          <div class="totals-box" id="docTotalsBox">
            <div class="totals-line"><span>Subtotal</span><span>${fmtMoney(t.subtotal)}</span></div>
            <div class="totals-line"><span>Discount</span><span>- ${fmtMoney(t.discountAmount)}</span></div>
            ${
              doc.taxEnabled
                ? `<div class="totals-line"><span>CGST (${t.gstRate / 2}%)</span><span>${fmtMoney(t.cgst)}</span></div>
                   <div class="totals-line"><span>SGST (${t.gstRate / 2}%)</span><span>${fmtMoney(t.sgst)}</span></div>`
                : ""
            }
            <div class="totals-line grand"><span>Grand Total</span><span>${fmtMoney(t.total)}</span></div>
            ${isBill ? `<div class="totals-line due"><span>Balance Due</span><span>${fmtMoney(t.balanceDue)}</span></div>` : ""}
          </div>

          ${
            isBill
              ? `<div class="row-2">
                   <div class="field">
                     <label>Paid / Advance (₹)</label>
                     <input id="docPaid" class="input" type="number" step="any" value="${doc.paidAmount}" />
                   </div>
                   <div class="field">
                     <label>Payment Method</label>
                     <select id="docPayMethod" class="select">
                       <option value="Unpaid" ${doc.paymentMethod === "Unpaid" ? "selected" : ""}>Unpaid</option>
                       <option value="Cash" ${doc.paymentMethod === "Cash" ? "selected" : ""}>Cash</option>
                       <option value="UPI" ${doc.paymentMethod === "UPI" ? "selected" : ""}>UPI</option>
                     </select>
                   </div>
                 </div>
                 <button id="markFullPaidBtn" class="btn btn-secondary btn-sm" style="margin-bottom:10px" type="button">Mark Full Amount Paid</button>`
              : ""
          }

          <div class="field">
            <label>Note / Regards (shown on Bill & WhatsApp)</label>
            <textarea id="docNote" class="textarea" placeholder="Thank you, regards...">${esc(doc.note || "")}</textarea>
          </div>

          <button id="saveDocBtn" class="btn btn-primary" style="width:100%" type="button">
            Save ${isBill ? "Bill & Update Stock" : "Estimate"}
          </button>
        `
      );

      // Bind fields
      const syncFields = () => {
        doc.date = $("#docDate").value;
        if (isBill) doc.billNo = $("#docNo").value.trim() || doc.billNo;
        else doc.estimateNo = $("#docNo").value.trim() || doc.estimateNo;
        doc.customerName = $("#docCustName").value.trim();
        doc.customerPhone = $("#docCustPhone").value.trim();
        doc.discountType = $("#docDiscType").value;
        doc.discountValue = Number($("#docDiscVal").value || 0);
        doc.taxEnabled = $("#docTaxToggle").checked;
        doc.gstRate = Number($("#docTaxRate").value || 0);
        if (isBill) {
          doc.paidAmount = Number($("#docPaid").value || 0);
          doc.paymentMethod = $("#docPayMethod").value;
        }
        doc.note = $("#docNote").value;
      };

      const refreshTotals = () => {
        syncFields();
        const nt = computeBillTotals(
          doc.items,
          doc.discountType,
          doc.discountValue,
          doc.taxEnabled,
          doc.gstRate,
          doc.paidAmount
        );
        const box = $("#docTotalsBox");
        if (box) {
          box.innerHTML = `
            <div class="totals-line"><span>Subtotal</span><span>${fmtMoney(nt.subtotal)}</span></div>
            <div class="totals-line"><span>Discount</span><span>- ${fmtMoney(nt.discountAmount)}</span></div>
            ${
              doc.taxEnabled
                ? `<div class="totals-line"><span>CGST (${nt.gstRate / 2}%)</span><span>${fmtMoney(nt.cgst)}</span></div>
                   <div class="totals-line"><span>SGST (${nt.gstRate / 2}%)</span><span>${fmtMoney(nt.sgst)}</span></div>`
                : ""
            }
            <div class="totals-line grand"><span>Grand Total</span><span>${fmtMoney(nt.total)}</span></div>
            ${isBill ? `<div class="totals-line due"><span>Balance Due</span><span>${fmtMoney(nt.balanceDue)}</span></div>` : ""}
          `;
        }
      };

      ["#docDiscType", "#docDiscVal", "#docTaxToggle", "#docTaxRate", "#docPaid"].forEach((s) => {
        const el = $(s);
        if (el) el.addEventListener("input", refreshTotals);
        if (el) el.addEventListener("change", refreshTotals);
      });

      const fullBtn = $("#markFullPaidBtn");
      if (fullBtn) {
        fullBtn.addEventListener("click", () => {
          syncFields();
          const nt = computeBillTotals(
            doc.items,
            doc.discountType,
            doc.discountValue,
            doc.taxEnabled,
            doc.gstRate,
            0
          );
          doc.paidAmount = nt.total;
          $("#docPaid").value = nt.total;
          if ($("#docPayMethod").value === "Unpaid") $("#docPayMethod").value = "Cash";
          refreshTotals();
        });
      }

      // Line editing
      document.querySelectorAll("[data-line-idx]").forEach((card) => {
        const idx = Number(card.dataset.lineIdx);
        card.querySelectorAll("[data-lf]").forEach((inp) => {
          inp.addEventListener("input", () => {
            const field = inp.dataset.lf;
            doc.items[idx][field] = field === "name" ? inp.value : Number(inp.value || 0);
            refreshTotals();
          });
        });
      });

      document.querySelectorAll("[data-rm-line]").forEach((btn) => {
        btn.addEventListener("click", () => {
          syncFields();
          doc.items.splice(Number(btn.dataset.rmLine), 1);
          renderBody();
        });
      });

      $("#addCustomLineBtn").addEventListener("click", () => {
        syncFields();
        doc.items.push({ itemId: null, name: "", qty: 1, unit: "pcs", mrp: 0, price: 0 });
        renderBody();
      });

      // Search & Pick Items Dropdown
      const searchEl = $("#docItemSearch");
      const dd = $("#docItemDropdown");
      const showDropdown = (query) => {
        const q = String(query || "").trim().toLowerCase();
        const matches = DB.getState().items.filter(
          (i) =>
            !q ||
            String(i.name || "").toLowerCase().includes(q) ||
            String(i.sku || "").toLowerCase().includes(q) ||
            String(i.category || "").toLowerCase().includes(q)
        );
        if (!matches.length) {
          dd.innerHTML = `<div class="picker-option"><span class="muted">No matching items. Use "+ Add Custom One-off Item".</span></div>`;
        } else {
          dd.innerHTML = matches
            .slice(0, 12)
            .map(
              (it) => `
              <button class="picker-option" data-pick-item="${esc(it.id)}" type="button">
                <div>
                  <div class="picker-opt-name">${esc(it.name)}</div>
                  <div class="picker-opt-sub">Stock: ${it.stock} ${esc(it.unit || "pcs")} · MRP ${fmtMoney(it.mrp)}</div>
                </div>
                <div class="picker-opt-price">${fmtMoney(it.price)}</div>
              </button>`
            )
            .join("");
        }
        dd.classList.remove("hidden");
        dd.querySelectorAll("[data-pick-item]").forEach((opt) => {
          opt.addEventListener("click", () => {
            syncFields();
            const item = DB.getState().items.find((x) => x.id === opt.dataset.pickItem);
            if (!item) return;
            const existing = doc.items.find((l) => l.itemId === item.id);
            if (existing) existing.qty = Number(existing.qty || 0) + 1;
            else
              doc.items.push({
                itemId: item.id,
                name: item.name,
                qty: 1,
                unit: item.unit || "pcs",
                mrp: Number(item.mrp || 0),
                price: Number(item.price || 0),
              });
            renderBody();
          });
        });
      };

      searchEl.addEventListener("focus", () => showDropdown(searchEl.value));
      searchEl.addEventListener("input", () => showDropdown(searchEl.value));

      // Save
      $("#saveDocBtn").addEventListener("click", () => {
        syncFields();
        if (!doc.items.length) {
          showToast("Add at least one item.");
          return;
        }
        const nt = computeBillTotals(
          doc.items,
          doc.discountType,
          doc.discountValue,
          doc.taxEnabled,
          doc.gstRate,
          doc.paidAmount
        );
        const saved = {
          ...doc,
          ...nt,
          paidAmount: isBill ? nt.paidAmount : 0,
          balanceDue: isBill ? nt.balanceDue : 0,
        };

        let stockUpdate = null;
        if (isBill) {
          const deltas = DB.computeStockDeltas(existingDoc || null, saved);
          stockUpdate = DB.applyStockDeltas(DB.getState().items, deltas);
        }

        DB.upsertRecord(
          isBill ? "bills" : "estimates",
          saved,
          `${existingDoc ? "Edited" : "Created"} ${isBill ? saved.billNo : saved.estimateNo} (${fmtMoney(saved.total)})`,
          stockUpdate
        );
        closeModal();
        showToast(isBill ? "Bill saved & stock updated!" : "Estimate saved!");
      });
    };

    renderBody();
  }

  // ---------- Item Editor ----------
  function openItemEditor(existing) {
    const it = existing
      ? { ...existing }
      : {
          id: genId("item"),
          name: "",
          sku: "",
          category: "General",
          unit: "pcs",
          mrp: 0,
          price: 0,
          stock: 0,
          lowStock: 5,
          gstRate: 18,
        };
    openModal(
      existing ? "Edit Item" : "Add New Item",
      `
        <div class="field">
          <label>Item Name</label>
          <input id="itName" class="input" placeholder="e.g. LED Bulb 9W" value="${esc(it.name)}" />
        </div>
        <div class="row-2">
          <div class="field">
            <label>SKU / Code</label>
            <input id="itSku" class="input" placeholder="e.g. LED-09" value="${esc(it.sku)}" />
          </div>
          <div class="field">
            <label>Category</label>
            <input id="itCat" class="input" placeholder="Lighting" value="${esc(it.category)}" />
          </div>
        </div>
        <div class="row-3">
          <div class="field">
            <label>Unit</label>
            <input id="itUnit" class="input" value="${esc(it.unit)}" />
          </div>
          <div class="field">
            <label>MRP (₹)</label>
            <input id="itMrp" class="input" type="number" step="any" value="${it.mrp}" />
          </div>
          <div class="field">
            <label>Price (₹)</label>
            <input id="itPrice" class="input" type="number" step="any" value="${it.price}" />
          </div>
        </div>
        <div class="row-3">
          <div class="field">
            <label>Stock Qty</label>
            <input id="itStock" class="input" type="number" step="any" value="${it.stock}" />
          </div>
          <div class="field">
            <label>Low Alert</label>
            <input id="itLow" class="input" type="number" step="any" value="${it.lowStock}" />
          </div>
          <div class="field">
            <label>GST %</label>
            <input id="itGst" class="input" type="number" step="any" value="${it.gstRate}" />
          </div>
        </div>
        <button id="saveItemBtn" class="btn btn-primary" style="width:100%" type="button">Save Item</button>
      `
    );
    $("#saveItemBtn").addEventListener("click", () => {
      const name = $("#itName").value.trim();
      if (!name) return showToast("Item name is required.");
      const rec = {
        ...it,
        name,
        sku: $("#itSku").value.trim(),
        category: $("#itCat").value.trim() || "General",
        unit: $("#itUnit").value.trim() || "pcs",
        mrp: Number($("#itMrp").value || 0),
        price: Number($("#itPrice").value || 0),
        stock: Number($("#itStock").value || 0),
        lowStock: Number($("#itLow").value || 0),
        gstRate: Number($("#itGst").value || 0),
      };
      DB.upsertRecord("items", rec, `${existing ? "Updated" : "Added"} item ${rec.name}`);
      closeModal();
      showToast("Item saved!");
    });
  }

  // ---------- Expense Editor ----------
  function openExpenseEditor(existing) {
    const exp = existing
      ? { ...existing }
      : {
          id: genId("exp"),
          date: todayStr(),
          category: "Stock Purchase",
          title: "",
          amount: 0,
          paymentMethod: "Cash",
          note: "",
        };
    openModal(
      existing ? "Edit Expense" : "Add Expense",
      `
        <div class="row-2">
          <div class="field">
            <label>Date</label>
            <input id="expDate" class="input" type="date" value="${esc(exp.date)}" />
          </div>
          <div class="field">
            <label>Amount (₹)</label>
            <input id="expAmt" class="input" type="number" step="any" value="${exp.amount}" />
          </div>
        </div>
        <div class="field">
          <label>Title</label>
          <input id="expTitle" class="input" placeholder="e.g. Cable Wholesale Purchase" value="${esc(exp.title)}" />
        </div>
        <div class="row-2">
          <div class="field">
            <label>Category</label>
            <input id="expCat" class="input" value="${esc(exp.category)}" />
          </div>
          <div class="field">
            <label>Paid Via</label>
            <select id="expMethod" class="select">
              <option value="Cash" ${exp.paymentMethod === "Cash" ? "selected" : ""}>Cash</option>
              <option value="UPI" ${exp.paymentMethod === "UPI" ? "selected" : ""}>UPI</option>
              <option value="Bank" ${exp.paymentMethod === "Bank" ? "selected" : ""}>Bank</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label>Note</label>
          <input id="expNote" class="input" value="${esc(exp.note || "")}" />
        </div>
        <button id="saveExpBtn" class="btn btn-primary" style="width:100%" type="button">Save Expense</button>
      `
    );
    $("#saveExpBtn").addEventListener("click", () => {
      const title = $("#expTitle").value.trim();
      const amount = Number($("#expAmt").value || 0);
      if (!title || amount <= 0) return showToast("Enter title and positive amount.");
      const rec = {
        ...exp,
        date: $("#expDate").value,
        title,
        amount,
        category: $("#expCat").value.trim() || "General",
        paymentMethod: $("#expMethod").value,
        note: $("#expNote").value.trim(),
      };
      DB.upsertRecord("expenses", rec, `${existing ? "Updated" : "Logged"} expense ${title} (${fmtMoney(amount)})`);
      closeModal();
      showToast("Expense saved!");
    });
  }

  // ---------- WhatsApp Composer ----------
  function openWhatsAppComposer(doc, isEstimate) {
    const s = DB.getState().settings || {};
    const docNo = isEstimate ? doc.estimateNo : doc.billNo;
    const itemsText = (doc.items || [])
      .map((l) => `• ${l.name} — ${l.qty} ${l.unit || "pcs"} × ${fmtMoney(l.price)} = ${fmtMoney(l.qty * l.price)}`)
      .join("\n");
    const phonesLine = (s.phones || []).join(" / ");

    const buildTemplate = (kind) => {
      if (kind === "upi") {
        if (!s.upiId) {
          showToast("Set your UPI ID in Settings first!");
          return null;
        }
        const amt = isEstimate ? doc.total : doc.balanceDue > 0 ? doc.balanceDue : doc.total;
        const upiUrl = `upi://pay?pa=${encodeURIComponent(s.upiId)}&pn=${encodeURIComponent(
          s.upiName || s.businessName
        )}&am=${Number(amt).toFixed(2)}&cu=INR&tn=${encodeURIComponent(docNo)}`;
        return `*${s.businessName}*\nPayment Request for *${docNo}*\nAmount Due: *${fmtMoney(amt)}*\n\nPay via UPI:\n${upiUrl}\n\nPlease reply with the payment screenshot once paid. Thank you!`;
      }
      if (kind === "review") {
        if (!s.googleReviewUrl) {
          showToast("Add your Google Review link in Settings first!");
          return null;
        }
        return `Thank you for choosing *${s.businessName}*! ⚡\nWe'd love your quick feedback on Google:\n${s.googleReviewUrl}\n\nRegards,\n${s.businessName}\n${phonesLine}`;
      }
      if (kind === "receipt") {
        return `*PAYMENT RECEIPT — ${s.businessName}*\nBill: *${docNo}*\nCustomer: ${doc.customerName || "Valued Customer"}\nPaid: *${fmtMoney(doc.paidAmount)}* (${doc.paymentMethod || "Cash"})\nBalance Due: *${fmtMoney(doc.balanceDue)}*\n\n${doc.note || s.defaultNote || ""}\n${phonesLine}`;
      }
      return `*${isEstimate ? "ESTIMATE" : "INVOICE"} — ${s.businessName}*\n${isEstimate ? "Estimate" : "Bill"} #: *${docNo}*\nDate: ${doc.date}\nCustomer: ${doc.customerName || "Walk-in"}\n\n${itemsText}\n\nSubtotal: ${fmtMoney(doc.subtotal)}${doc.discountAmount ? `\nDiscount: -${fmtMoney(doc.discountAmount)}` : ""}${doc.taxEnabled ? `\nCGST (${doc.gstRate / 2}%): ${fmtMoney(doc.cgst)}\nSGST (${doc.gstRate / 2}%): ${fmtMoney(doc.sgst)}` : ""}\n*Total: ${fmtMoney(doc.total)}*${!isEstimate ? `\nPaid: ${fmtMoney(doc.paidAmount)} (${doc.paymentMethod || "Unpaid"})\n*Balance Due: ${fmtMoney(doc.balanceDue)}*` : ""}\n\n${doc.note || s.defaultNote || ""}\n${s.address || ""}\nPh: ${phonesLine}`;
    };

    const waPhone = normalizePhoneForWa(doc.customerPhone);
    openModal(
      `WhatsApp — ${docNo}`,
      `
        <div class="chips">
          <button class="chip active" data-wa-tpl="summary" type="button">${isEstimate ? "Estimate" : "Bill Summary"}</button>
          ${!isEstimate ? `<button class="chip" data-wa-tpl="receipt" type="button">Receipt</button>` : ""}
          <button class="chip" data-wa-tpl="upi" type="button">UPI Link</button>
          <button class="chip" data-wa-tpl="review" type="button">Review Link</button>
        </div>
        <div class="field">
          <label>Message (Editable before sending)</label>
          <textarea id="waMsgText" class="textarea" style="min-height:190px">${esc(buildTemplate("summary"))}</textarea>
        </div>
        <div class="row-2">
          <button id="waDirectBtn" class="btn btn-ok" type="button">${waPhone ? "Send to " + esc(doc.customerPhone) : "Choose Chat"}</button>
          <button id="waChooseBtn" class="btn btn-secondary" type="button">Choose Chat</button>
        </div>
      `
    );

    document.querySelectorAll("[data-wa-tpl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const txt = buildTemplate(btn.dataset.waTpl);
        if (txt === null) return;
        document.querySelectorAll("[data-wa-tpl]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        $("#waMsgText").value = txt;
      });
    });

    const openWa = (useDirect) => {
      const msg = encodeURIComponent($("#waMsgText").value);
      const url = useDirect && waPhone ? `https://wa.me/${waPhone}?text=${msg}` : `https://wa.me/?text=${msg}`;
      window.open(url, "_blank", "noopener");
    };
    $("#waDirectBtn").addEventListener("click", () => openWa(true));
    $("#waChooseBtn").addEventListener("click", () => openWa(false));
  }

  // ---------- Print View ----------
  function printDocument(doc, isEstimate) {
    const s = DB.getState().settings || {};
    const docNo = isEstimate ? doc.estimateNo : doc.billNo;
    $("#printArea").innerHTML = `
      <div class="print-head">
        <img src="logo.png" alt="Logo" />
        <div>
          <h2 style="margin:0">${esc(s.businessName)}</h2>
          <div>${esc(s.address)}</div>
          <div>Ph: ${esc((s.phones || []).join(", "))}</div>
        </div>
      </div>
      <div style="display:flex;justify-content:space-between;margin-bottom:10px">
        <div><strong>${isEstimate ? "ESTIMATE" : "TAX / CASH BILL"}:</strong> ${esc(docNo)}<br/><strong>Date:</strong> ${esc(doc.date)}</div>
        <div style="text-align:right"><strong>Customer:</strong> ${esc(doc.customerName || "Walk-in")}<br/>${doc.customerPhone ? "<strong>Ph:</strong> " + esc(doc.customerPhone) : ""}</div>
      </div>
      <table>
        <thead><tr><th>#</th><th>Item</th><th>Qty</th><th>MRP</th><th>Rate</th><th>Amount</th></tr></thead>
        <tbody>
          ${(doc.items || [])
            .map(
              (l, i) => `<tr>
                <td>${i + 1}</td>
                <td>${esc(l.name)}</td>
                <td>${l.qty} ${esc(l.unit || "pcs")}</td>
                <td>${fmtMoney(l.mrp)}</td>
                <td>${fmtMoney(l.price)}</td>
                <td>${fmtMoney(l.qty * l.price)}</td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>
      <div style="max-width:280px;margin-left:auto">
        <div style="display:flex;justify-content:space-between"><span>Subtotal:</span><span>${fmtMoney(doc.subtotal)}</span></div>
        ${doc.discountAmount ? `<div style="display:flex;justify-content:space-between"><span>Discount:</span><span>-${fmtMoney(doc.discountAmount)}</span></div>` : ""}
        ${doc.taxEnabled ? `<div style="display:flex;justify-content:space-between"><span>CGST (${doc.gstRate / 2}%):</span><span>${fmtMoney(doc.cgst)}</span></div><div style="display:flex;justify-content:space-between"><span>SGST (${doc.gstRate / 2}%):</span><span>${fmtMoney(doc.sgst)}</span></div>` : ""}
        <div style="display:flex;justify-content:space-between;font-weight:bold;font-size:16px;border-top:1px solid #000;margin-top:4px;padding-top:4px"><span>Total:</span><span>${fmtMoney(doc.total)}</span></div>
        ${!isEstimate ? `<div style="display:flex;justify-content:space-between"><span>Paid (${esc(doc.paymentMethod)}):</span><span>${fmtMoney(doc.paidAmount)}</span></div><div style="display:flex;justify-content:space-between;font-weight:bold"><span>Balance Due:</span><span>${fmtMoney(doc.balanceDue)}</span></div>` : ""}
      </div>
      ${doc.note ? `<div style="margin-top:20px;padding-top:10px;border-top:1px dashed #aaa"><strong>Note / Regards:</strong> ${esc(doc.note)}</div>` : ""}
    `;
    window.print();
  }

  // ---------- Audit Log ----------
  function openAuditLog() {
    const logs = DB.getState().auditLog || [];
    openModal(
      `Audit Log (${logs.length})`,
      logs.length
        ? logs
            .slice(0, 60)
            .map(
              (l) => `
              <div style="padding:8px 0;border-bottom:1px solid var(--border)">
                <div style="font-size:13px;font-weight:700">${esc(l.summary)}</div>
                <div class="muted">${esc(new Date(l.timestamp).toLocaleString("en-IN"))} · ${esc(l.action)} · ${esc(l.actor)}</div>
              </div>`
            )
            .join("")
        : `<div class="muted">No audit entries yet.</div>`
    );
  }

  // ---------- Settings ----------
  function openSettings() {
    const s = DB.getState().settings || {};
    const status = DB.getStatus();
    openModal(
      "Settings & Cloud Sync",
      `
        <div class="field"><label>Business Name</label><input id="setBizName" class="input" value="${esc(s.businessName)}" /></div>
        <div class="field"><label>Address</label><input id="setAddr" class="input" value="${esc(s.address)}" /></div>
        <div class="field"><label>Phones (comma separated)</label><input id="setPhones" class="input" value="${esc((s.phones || []).join(", "))}" /></div>
        <div class="row-2">
          <div class="field"><label>Bill Prefix</label><input id="setBillPfx" class="input" value="${esc(s.billPrefix || "PE")}" /></div>
          <div class="field"><label>Estimate Prefix</label><input id="setEstPfx" class="input" value="${esc(s.estimatePrefix || "EST")}" /></div>
        </div>
        <div class="switch-row">
          <div><div style="font-weight:700;font-size:13px">Default GST On New Bills</div><div class="muted">Can still toggle per bill</div></div>
          <div style="display:flex;align-items:center;gap:8px">
            <input id="setGstRate" class="input" style="width:68px;min-height:36px" type="number" step="any" value="${s.gstRate || 18}" />
            <input id="setTaxOn" type="checkbox" style="width:20px;height:20px;accent-color:var(--accent)" ${s.taxEnabled ? "checked" : ""} />
          </div>
        </div>
        <div class="field"><label>Default Note / Regards on Bill</label><textarea id="setNote" class="textarea">${esc(s.defaultNote || "")}</textarea></div>
        <div class="row-2">
          <div class="field"><label>UPI ID</label><input id="setUpiId" class="input" placeholder="name@upi" value="${esc(s.upiId || "")}" /></div>
          <div class="field"><label>UPI Payee Name</label><input id="setUpiName" class="input" value="${esc(s.upiName || "")}" /></div>
        </div>
        <div class="field"><label>Google Review Link</label><input id="setReview" class="input" placeholder="https://g.page/..." value="${esc(s.googleReviewUrl || "")}" /></div>
        <div class="field"><label>Google Apps Script Web App URL (/exec)</label><input id="setGsUrl" class="input" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(s.sheetsWebAppUrl || (CFG.googleSheets && CFG.googleSheets.webAppUrl) || "")}" /></div>
        <div class="field"><label>Sheets Sync TEAM_PIN (stored locally only)</label><input id="setGsPin" class="input" type="password" placeholder="Leave blank to keep existing" /></div>
        <button id="saveSettingsBtn" class="btn btn-primary" style="width:100%;margin-bottom:14px" type="button">Save & Sync Settings</button>

        <hr style="border:none;border-top:1px solid var(--border);margin:12px 0" />
        <div class="muted" style="margin-bottom:8px">
          Firebase: <b>${status.firebaseConnected ? "Connected" : status.firebaseError || "Not signed in"}</b>${status.userEmail ? " (" + esc(status.userEmail) + ")" : ""}<br/>
          Sheets: <b>${status.sheetsConnected ? "Synced" : status.sheetsError || "Not configured"}</b>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">
          <button id="expBillsCsv" class="btn btn-secondary btn-sm" type="button">Bills CSV</button>
          <button id="expItemsCsv" class="btn btn-secondary btn-sm" type="button">Items CSV</button>
          <button id="expExpCsv" class="btn btn-secondary btn-sm" type="button">Expenses CSV</button>
          <button id="expJsonBtn" class="btn btn-secondary btn-sm" type="button">JSON Backup</button>
          <label class="btn btn-navy btn-sm" style="cursor:pointer">JSON Restore<input id="impJsonInput" type="file" accept=".json,application/json" hidden /></label>
        </div>
        <div class="row-2">
          <button id="lockAppBtn" class="btn btn-secondary btn-sm" type="button">Lock Counter</button>
          <button id="settingsAuthBtn" class="btn btn-danger btn-sm" type="button">${status.userEmail ? "Sign Out Cloud" : "Cloud Login"}</button>
        </div>
      `
    );

    $("#saveSettingsBtn").addEventListener("click", () => {
      const gsPin = $("#setGsPin").value.trim();
      if (gsPin) DB.setGsPin(gsPin);
      DB.updateSettings({
        businessName: $("#setBizName").value.trim() || "POPY ELECTRICALS",
        address: $("#setAddr").value.trim(),
        phones: $("#setPhones").value.split(",").map((x) => x.trim()).filter(Boolean),
        billPrefix: $("#setBillPfx").value.trim() || "PE",
        estimatePrefix: $("#setEstPfx").value.trim() || "EST",
        taxEnabled: $("#setTaxOn").checked,
        gstRate: Number($("#setGstRate").value || 18),
        defaultNote: $("#setNote").value,
        upiId: $("#setUpiId").value.trim(),
        upiName: $("#setUpiName").value.trim(),
        googleReviewUrl: $("#setReview").value.trim(),
        sheetsWebAppUrl: $("#setGsUrl").value.trim(),
      });
      closeModal();
      showToast("Settings saved & syncing to Firebase + Sheets!");
    });

    $("#expBillsCsv").addEventListener("click", () => downloadFile(DB.exportBillsCsv(), `popy-bills-${todayStr()}.csv`, "text/csv;charset=utf-8"));
    $("#expItemsCsv").addEventListener("click", () => downloadFile(DB.exportItemsCsv(), `popy-items-${todayStr()}.csv`, "text/csv;charset=utf-8"));
    $("#expExpCsv").addEventListener("click", () => downloadFile(DB.exportExpensesCsv(), `popy-expenses-${todayStr()}.csv`, "text/csv;charset=utf-8"));
    $("#expJsonBtn").addEventListener("click", () => downloadFile(DB.exportJson(), `popy-backup-${todayStr()}.json`, "application/json"));

    $("#impJsonInput").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        await DB.restoreFromJson(parsed);
        closeModal();
        showToast("JSON restored, merged & pushed to clouds!");
      } catch (err) {
        showToast("Invalid JSON backup file.");
      }
    });

    $("#lockAppBtn").addEventListener("click", () => {
      unlockedSession = false;
      sessionStorage.removeItem("popy_unlocked");
      closeModal();
      showGate();
    });

    $("#settingsAuthBtn").addEventListener("click", async () => {
      if (status.userEmail) {
        await DB.signOutUser();
        closeModal();
        showToast("Signed out of Firebase Cloud.");
      } else {
        unlockedSession = false;
        closeModal();
        showGate();
      }
    });
  }

  // ---------- Main Render ----------
  function render() {
    updateHeaderStatus();
    const state = DB.getState();
    const main = $("#appMain");

    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === activeTab);
    });

    if (activeTab === "dashboard") main.innerHTML = renderDashboard(state);
    else if (activeTab === "bills") main.innerHTML = renderBills(state);
    else if (activeTab === "estimates") main.innerHTML = renderEstimates(state);
    else if (activeTab === "items") main.innerHTML = renderItems(state);
    else if (activeTab === "expenses") main.innerHTML = renderExpenses(state);

    bindViewEvents(state);
  }

  function bindViewEvents(state) {
    const on = (id, ev, fn) => {
      const el = $(id);
      if (el) el.addEventListener(ev, fn);
    };

    // Dashboard
    on("#qaNewBill", "click", () => openDocEditor("bill"));
    on("#qaNewEst", "click", () => openDocEditor("estimate"));
    on("#qaNewExp", "click", () => openExpenseEditor());
    on("#seeAllBillsBtn", "click", () => {
      activeTab = "bills";
      render();
    });
    on("#viewLowStockBtn", "click", () => {
      activeTab = "items";
      render();
    });

    // Bills
    on("#newBillBtn", "click", () => openDocEditor("bill"));
    on("#auditLogBtn", "click", openAuditLog);
    on("#billSearchInput", "input", (e) => {
      billSearch = e.target.value;
      render();
      const inp = $("#billSearchInput");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    on("#billSortSelect", "change", (e) => {
      billSort = e.target.value;
      render();
    });
    document.querySelectorAll("[data-bill-filter]").forEach((b) =>
      b.addEventListener("click", () => {
        billFilter = b.dataset.billFilter;
        render();
      })
    );
    document.querySelectorAll("[data-edit-bill]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.bills.find((x) => x.id === b.dataset.editBill);
        if (doc) openDocEditor("bill", doc);
      })
    );
    document.querySelectorAll("[data-wa-bill]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.bills.find((x) => x.id === b.dataset.waBill);
        if (doc) openWhatsAppComposer(doc, false);
      })
    );
    document.querySelectorAll("[data-print-bill]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.bills.find((x) => x.id === b.dataset.printBill);
        if (doc) printDocument(doc, false);
      })
    );
    document.querySelectorAll("[data-cancel-bill]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.bills.find((x) => x.id === b.dataset.cancelBill);
        if (!doc || !confirm(`Cancel ${doc.billNo}? Stock quantities will be restored.`)) return;
        const cancelled = { ...doc, status: "Cancelled" };
        const deltas = DB.computeStockDeltas(doc, cancelled);
        const stockUpdate = DB.applyStockDeltas(DB.getState().items, deltas);
        DB.upsertRecord("bills", cancelled, `Cancelled ${doc.billNo} (stock restored)`, stockUpdate);
        showToast(`${doc.billNo} cancelled & stock restored.`);
      })
    );
    document.querySelectorAll("[data-delete-bill]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.bills.find((x) => x.id === b.dataset.deleteBill);
        if (!doc || !confirm(`Permanently delete ${doc.billNo}?`)) return;
        const deltas = DB.computeStockDeltas(doc, null);
        const stockUpdate = DB.applyStockDeltas(DB.getState().items, deltas);
        DB.deleteRecord("bills", doc.id, `Deleted ${doc.billNo}`, stockUpdate);
        showToast(`${doc.billNo} deleted.`);
      })
    );

    // Estimates
    on("#newEstBtn", "click", () => openDocEditor("estimate"));
    on("#estSearchInput", "input", (e) => {
      estSearch = e.target.value;
      render();
      const inp = $("#estSearchInput");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    document.querySelectorAll("[data-edit-est]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.estimates.find((x) => x.id === b.dataset.editEst);
        if (doc) openDocEditor("estimate", doc);
      })
    );
    document.querySelectorAll("[data-wa-est]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.estimates.find((x) => x.id === b.dataset.waEst);
        if (doc) openWhatsAppComposer(doc, true);
      })
    );
    document.querySelectorAll("[data-print-est]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.estimates.find((x) => x.id === b.dataset.printEst);
        if (doc) printDocument(doc, true);
      })
    );
    document.querySelectorAll("[data-delete-est]").forEach((b) =>
      b.addEventListener("click", () => {
        const doc = state.estimates.find((x) => x.id === b.dataset.deleteEst);
        if (!doc || !confirm(`Delete ${doc.estimateNo}?`)) return;
        DB.deleteRecord("estimates", doc.id, `Deleted estimate ${doc.estimateNo}`);
      })
    );
    document.querySelectorAll("[data-convert-est]").forEach((b) =>
      b.addEventListener("click", () => {
        const est = state.estimates.find((x) => x.id === b.dataset.convertEst);
        if (!est) return;
        const s = DB.getState().settings || {};
        const newBill = {
          ...est,
          id: genId("bill"),
          billNo: nextNumber("bills", s.billPrefix || "PE", "billNo"),
          date: todayStr(),
          paidAmount: 0,
          balanceDue: Number(est.total || 0),
          paymentMethod: "Unpaid",
          status: "Active",
        };
        const deltas = DB.computeStockDeltas(null, newBill);
        const stockUpdate = DB.applyStockDeltas(DB.getState().items, deltas);
        DB.upsertRecord("bills", newBill, `Converted ${est.estimateNo} → ${newBill.billNo}`, stockUpdate);
        DB.upsertRecord("estimates", { ...est, convertedBillId: newBill.id }, `Marked ${est.estimateNo} converted`);
        activeTab = "bills";
        showToast(`Converted to ${newBill.billNo} & stock deducted!`);
      })
    );

    // Items
    on("#newItemBtn", "click", () => openItemEditor());
    on("#loadStarterBtn", "click", () => {
      (CFG.starterItems || []).forEach((it) => DB.upsertRecord("items", { ...it }));
      showToast("Starter electrical items loaded!");
    });
    on("#itemSearchInput", "input", (e) => {
      itemSearch = e.target.value;
      render();
      const inp = $("#itemSearchInput");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    document.querySelectorAll("[data-item-cat]").forEach((b) =>
      b.addEventListener("click", () => {
        itemCategory = b.dataset.itemCat;
        render();
      })
    );
    document.querySelectorAll("[data-stock-adj]").forEach((b) =>
      b.addEventListener("click", () => {
        const it = state.items.find((x) => x.id === b.dataset.stockAdj);
        if (!it) return;
        const delta = Number(b.dataset.delta || 0);
        const nextStock = Math.max(0, Number(it.stock || 0) + delta);
        DB.upsertRecord("items", { ...it, stock: nextStock }, `Stock adjusted ${it.name}: ${it.stock} → ${nextStock}`);
      })
    );
    document.querySelectorAll("[data-edit-item]").forEach((b) =>
      b.addEventListener("click", () => {
        const it = state.items.find((x) => x.id === b.dataset.editItem);
        if (it) openItemEditor(it);
      })
    );
    document.querySelectorAll("[data-delete-item]").forEach((b) =>
      b.addEventListener("click", () => {
        const it = state.items.find((x) => x.id === b.dataset.deleteItem);
        if (!it || !confirm(`Delete ${it.name}?`)) return;
        DB.deleteRecord("items", it.id, `Deleted item ${it.name}`);
      })
    );

    // Expenses
    on("#newExpenseBtn", "click", () => openExpenseEditor());
    on("#expSearchInput", "input", (e) => {
      expenseSearch = e.target.value;
      render();
      const inp = $("#expSearchInput");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    document.querySelectorAll("[data-edit-exp]").forEach((b) =>
      b.addEventListener("click", () => {
        const exp = state.expenses.find((x) => x.id === b.dataset.editExp);
        if (exp) openExpenseEditor(exp);
      })
    );
    document.querySelectorAll("[data-delete-exp]").forEach((b) =>
      b.addEventListener("click", () => {
        const exp = state.expenses.find((x) => x.id === b.dataset.deleteExp);
        if (!exp || !confirm(`Delete expense "${exp.title}"?`)) return;
        DB.deleteRecord("expenses", exp.id, `Deleted expense ${exp.title}`);
      })
    );
  }

  // ---------- Bootstrap ----------
  function init() {
    document.querySelectorAll(".nav-btn").forEach((btn) =>
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab;
        render();
      })
    );

    $("#settingsBtn").addEventListener("click", openSettings);
    $("#refreshBtn").addEventListener("click", async () => {
      showToast("Refreshing & syncing…");
      const res = await DB.refreshAll();
      if (res && res.offline) showToast("Offline — showing saved local data.");
      else if (res && res.ok) showToast("Synced with cloud!");
    });

    $("#installBtn").addEventListener("click", async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        updateInstallButton();
      } else if (isIos()) {
        openModal(
          "Install on iPhone / iPad",
          `<p style="margin-top:0">1. Tap the <b>Share</b> button in Safari.<br/>2. Scroll down and tap <b>Add to Home Screen</b>.<br/>3. Tap <b>Add</b> to install POPY ELECTRICALS as an app.</p>`
        );
      }
    });

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallButton();
    });
    window.addEventListener("appinstalled", updateInstallButton);
    updateInstallButton();

    // Service Worker registration + update check on reopen
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("./sw.js")
        .then((reg) => {
          reg.update().catch(() => {});
          document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") {
              reg.update().catch(() => {});
              DB.refreshAll({ silentIfNoPin: true });
            }
          });
        })
        .catch(() => {});
    }

    // Auto-refresh every 25s when visible
    setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        DB.refreshAll({ silentIfNoPin: true });
      }
    }, 25000);

    DB.onNeedsGsPin(() => {
      if (unlockedSession) maybePromptGsPin();
    });
    DB.subscribe(() => {
      if (unlockedSession) render();
      else updateHeaderStatus();
    });
    DB.initFirebase();

    if (unlockedSession) {
      render();
      DB.refreshAll({ silentIfNoPin: true });
      maybePromptGsPin();
    } else {
      showGate();
      render();
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
