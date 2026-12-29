/**
 * POPY ELECTRICALS — Triple-Layer Data-Safety & Sync Engine
 * Layer 1: LocalStorage (instant offline cache + CSV/JSON export & restore)
 * Layer 2: Firebase Firestore (Email/Password Auth + offline persistence + real-time merge)
 * Layer 3: Google Sheets via Apps Script (upsert by ID + TEAM_PIN verification)
 *
 * Pure merge functions are exported for automated Node tests (tests/sync-tests.js).
 */
(function (root) {
  "use strict";

  const STORAGE_KEY = "popy_electricals_state_v1";
  const GS_PIN_KEY = "popy_electricals_gs_pin_v1";
  const LOCAL_PIN_HASH_KEY = "popy_electricals_device_pin_hash_v1";
  const LOCKOUT_KEY = "popy_electricals_lockout_v1";
  const COLLECTIONS = ["bills", "estimates", "items", "expenses"];

  function parseTs(val) {
    if (!val) return 0;
    if (typeof val === "number") return Number.isFinite(val) ? val : 0;
    const t = Date.parse(String(val));
    return Number.isNaN(t) ? 0 : t;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function getDeletedTs(entry) {
    if (!entry) return 0;
    if (typeof entry === "object" && entry.deletedAt) return parseTs(entry.deletedAt);
    return parseTs(entry);
  }

  function mergeTombstones(localMap, remoteMap) {
    const out = {};
    const a = localMap && typeof localMap === "object" ? localMap : {};
    const b = remoteMap && typeof remoteMap === "object" ? remoteMap : {};
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    keys.forEach((id) => {
      const ta = getDeletedTs(a[id]);
      const tb = getDeletedTs(b[id]);
      const maxTs = Math.max(ta, tb);
      if (maxTs > 0) {
        out[id] = { deletedAt: new Date(maxTs).toISOString() };
      }
    });
    return out;
  }

  /**
   * Merge two arrays of records with delete tombstones.
   * Rules:
   * 1. Never blindly replace local with remote (empty remote keeps all local records).
   * 2. Newest `updatedAt` wins on ID conflict.
   * 3. Tombstone hides record iff `deletedAt >= record.updatedAt`.
   * 4. Newer record (e.g. JSON restore stamped with fresh `updatedAt > deletedAt`)
   *    cleanly overrides a tombstone and clears it from the returned `deletedIds`.
   */
  function mergeRecords(localList, remoteList, localDeleted, remoteDeleted) {
    const deletedIds = mergeTombstones(localDeleted, remoteDeleted);
    const byId = new Map();

    const consider = (rec) => {
      if (!rec || !rec.id) return;
      const id = String(rec.id);
      const ts = parseTs(rec.updatedAt || rec.createdAt);
      const prev = byId.get(id);
      if (!prev || ts > prev._ts) {
        byId.set(id, { ...rec, id, _ts: ts });
      }
    };

    (Array.isArray(localList) ? localList : []).forEach(consider);
    (Array.isArray(remoteList) ? remoteList : []).forEach(consider);

    const merged = [];
    byId.forEach((rec, id) => {
      const delTs = getDeletedTs(deletedIds[id]);
      if (delTs > 0) {
        if (rec._ts > delTs) {
          // Newer restore/edit overrides older delete tombstone.
          delete deletedIds[id];
        } else {
          // Tombstone wins — prevent zombie resurrection.
          return;
        }
      }
      const clean = { ...rec };
      delete clean._ts;
      merged.push(clean);
    });

    // Sort newest first for consistent UI order
    merged.sort((a, b) => parseTs(b.updatedAt || b.date || b.createdAt) - parseTs(a.updatedAt || a.date || a.createdAt));
    return { records: merged, deletedIds };
  }

  /**
   * Merge AuditLog entries (append-only, deduplicated by id, newest first, capped at 500).
   */
  function mergeAuditLog(localLog, remoteLog) {
    const byId = new Map();
    const add = (entry) => {
      if (!entry || !entry.id) return;
      byId.set(String(entry.id), entry);
    };
    (Array.isArray(localLog) ? localLog : []).forEach(add);
    (Array.isArray(remoteLog) ? remoteLog : []).forEach(add);
    const list = Array.from(byId.values());
    list.sort((a, b) => parseTs(b.timestamp) - parseTs(a.timestamp));
    return list.slice(0, 500);
  }

  /**
   * Timestamp-aware merge for Settings (never wipes local if remote is empty/older).
   */
  function mergeSettings(localSettings, remoteSettings) {
    const a = localSettings && typeof localSettings === "object" ? localSettings : null;
    const b = remoteSettings && typeof remoteSettings === "object" ? remoteSettings : null;
    if (!a && !b) return {};
    if (!b) return { ...a };
    if (!a) return { ...b };
    const ta = parseTs(a.updatedAt);
    const tb = parseTs(b.updatedAt);
    return tb > ta ? { ...a, ...b } : { ...b, ...a };
  }

  /**
   * Compute per-item stock quantity deltas when a bill changes.
   * Positive delta = deduct from stock; Negative delta = restore to stock.
   * Cancelled bills have zero active deduction (so cancelling restores stock).
   */
  function computeStockDeltas(previousBill, nextBill) {
    const deltas = {};
    const addQty = (bill, sign) => {
      if (!bill || bill.status === "Cancelled" || !Array.isArray(bill.items)) return;
      bill.items.forEach((line) => {
        if (!line || !line.itemId) return;
        const qty = Number(line.qty || 0);
        if (!qty) return;
        deltas[line.itemId] = (deltas[line.itemId] || 0) + sign * qty;
      });
    };
    addQty(previousBill, -1); // restore previous bill qty
    addQty(nextBill, +1); // deduct next bill qty
    return deltas;
  }

  /**
   * Apply stock deltas to items array immutably and stamp updatedAt on modified items.
   */
  function applyStockDeltas(items, deltas, stamp) {
    const ts = stamp || nowIso();
    const list = Array.isArray(items) ? items : [];
    const changed = [];
    const updated = list.map((item) => {
      const delta = Number(deltas && deltas[item.id] ? deltas[item.id] : 0);
      if (!delta) return item;
      const nextStock = Math.max(0, Math.round((Number(item.stock || 0) - delta) * 1000) / 1000);
      const nextItem = { ...item, stock: nextStock, updatedAt: ts };
      changed.push(nextItem);
      return nextItem;
    });
    return { items: updated, changedItems: changed };
  }

  function defaultSettingsFromConfig(cfg) {
    const b = (cfg && cfg.business) || {};
    const t = (cfg && cfg.defaultTax) || {};
    const p = (cfg && cfg.defaultPaymentLinks) || {};
    return {
      businessName: b.name || "POPY ELECTRICALS",
      tagline: b.tagline || "Electricals & Hardware",
      address: b.address || "",
      phones: Array.isArray(b.phones) ? b.phones.slice() : [],
      billPrefix: b.billPrefix || "PE",
      estimatePrefix: b.estimatePrefix || "EST",
      defaultNote: b.defaultNote || "Thank you for shopping with POPY ELECTRICALS. Regards!",
      taxEnabled: Boolean(t.enabled),
      gstRate: Number(t.gstRate || 18),
      upiId: p.upiId || "",
      upiName: p.upiName || b.name || "POPY ELECTRICALS",
      googleReviewUrl: p.googleReviewUrl || "",
      updatedAt: "1970-01-01T00:00:00.000Z",
    };
  }

  function createEmptyState(cfg) {
    return {
      bills: [],
      estimates: [],
      items: [],
      expenses: [],
      auditLog: [],
      deletedIds: { bills: {}, estimates: {}, items: {}, expenses: {} },
      settings: defaultSettingsFromConfig(cfg),
      lastSyncAt: null,
    };
  }

  function normalizeState(raw, cfg) {
    const base = createEmptyState(cfg);
    if (!raw || typeof raw !== "object") return base;
    const del = raw.deletedIds && typeof raw.deletedIds === "object" ? raw.deletedIds : {};
    return {
      bills: Array.isArray(raw.bills) ? raw.bills : [],
      estimates: Array.isArray(raw.estimates) ? raw.estimates : [],
      items: Array.isArray(raw.items) ? raw.items : [],
      expenses: Array.isArray(raw.expenses) ? raw.expenses : [],
      auditLog: Array.isArray(raw.auditLog) ? raw.auditLog : [],
      deletedIds: {
        bills: del.bills && typeof del.bills === "object" ? del.bills : {},
        estimates: del.estimates && typeof del.estimates === "object" ? del.estimates : {},
        items: del.items && typeof del.items === "object" ? del.items : {},
        expenses: del.expenses && typeof del.expenses === "object" ? del.expenses : {},
      },
      settings: {
        ...base.settings,
        ...(raw.settings && typeof raw.settings === "object" ? raw.settings : {}),
      },
      lastSyncAt: raw.lastSyncAt || null,
    };
  }

  /**
   * Merge two full app state objects losslessly.
   */
  function mergeStates(localState, remoteState, cfg) {
    const loc = normalizeState(localState, cfg);
    const rem = normalizeState(remoteState, cfg);
    const out = createEmptyState(cfg);

    COLLECTIONS.forEach((col) => {
      const m = mergeRecords(loc[col], rem[col], loc.deletedIds[col], rem.deletedIds[col]);
      out[col] = m.records;
      out.deletedIds[col] = m.deletedIds;
    });

    out.auditLog = mergeAuditLog(loc.auditLog, rem.auditLog);
    out.settings = mergeSettings(loc.settings, rem.settings);
    out.lastSyncAt = nowIso();
    return out;
  }

  async function sha256Hex(text) {
    const str = String(text || "");
    if (typeof crypto !== "undefined" && crypto.subtle && typeof TextEncoder !== "undefined") {
      const buf = new TextEncoder().encode(str);
      const digest = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
    throw new Error("Web Crypto API unavailable for SHA-256 hashing.");
  }

  function escapeCsvCell(value) {
    const s = value === undefined || value === null ? "" : String(value);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function rowsToCsv(headers, rows) {
    const lines = [headers.map(escapeCsvCell).join(",")];
    rows.forEach((row) => {
      lines.push(headers.map((h) => escapeCsvCell(row[h])).join(","));
    });
    return "\uFEFF" + lines.join("\r\n"); // BOM for clean Excel UTF-8 ₹ symbol rendering
  }

  // Export pure helpers for Node tests
  const pureApi = {
    parseTs,
    mergeTombstones,
    mergeRecords,
    mergeAuditLog,
    mergeSettings,
    mergeStates,
    computeStockDeltas,
    applyStockDeltas,
    normalizeState,
    createEmptyState,
    rowsToCsv,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = pureApi;
  }

  // Browser runtime wrapper
  if (typeof window === "undefined") return;

  const cfg = window.POPY_CONFIG || {};
  let firebaseApp = null;
  let fbAuth = null;
  let fbDb = null;
  let unsubs = [];
  let listeners = new Set();
  let state = loadLocal();
  let syncStatus = {
    online: navigator.onLine,
    firebaseConnected: false,
    firebaseError: "",
    sheetsConnected: false,
    sheetsError: "",
    lastSyncAt: state.lastSyncAt,
    syncing: false,
    userEmail: "",
  };
  let needsGsPinHandler = null;
  let authChangeHandler = null;

  function loadLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyState(cfg);
      return normalizeState(JSON.parse(raw), cfg);
    } catch (e) {
      return createEmptyState(cfg);
    }
  }

  function saveLocal(nextState) {
    state = normalizeState(nextState, cfg);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // Storage quota error ignored safely
    }
    notify();
  }

  function notify() {
    listeners.forEach((fn) => {
      try {
        fn(state, { ...syncStatus });
      } catch (e) {
        // ignore listener errors
      }
    });
  }

  function getGsPin() {
    try {
      return localStorage.getItem(GS_PIN_KEY) || "";
    } catch (e) {
      return "";
    }
  }

  function setGsPin(pin) {
    try {
      if (pin) localStorage.setItem(GS_PIN_KEY, String(pin).trim());
      else localStorage.removeItem(GS_PIN_KEY);
    } catch (e) {
      // ignore
    }
  }

  function getEffectivePinHash() {
    if (cfg.auth && cfg.auth.pinHash) return String(cfg.auth.pinHash).trim().toLowerCase();
    try {
      return String(localStorage.getItem(LOCAL_PIN_HASH_KEY) || "").trim().toLowerCase();
    } catch (e) {
      return "";
    }
  }

  async function setLocalDevicePin(pin) {
    const salt = (cfg.auth && cfg.auth.salt) || "popy-electricals-2026";
    const hash = await sha256Hex(salt + ":" + String(pin || "").trim());
    localStorage.setItem(LOCAL_PIN_HASH_KEY, hash);
    return hash;
  }

  async function verifyDevicePin(pin) {
    const expected = getEffectivePinHash();
    if (!expected) return { ok: true, unset: true };
    const salt = (cfg.auth && cfg.auth.salt) || "popy-electricals-2026";
    const hash = await sha256Hex(salt + ":" + String(pin || "").trim());
    return { ok: hash === expected, unset: false };
  }

  function getLockoutInfo() {
    try {
      const raw = JSON.parse(localStorage.getItem(LOCKOUT_KEY) || "{}");
      const now = Date.now();
      const lockedUntil = Number(raw.lockedUntil || 0);
      return {
        attempts: Number(raw.attempts || 0),
        lockedUntil,
        remainingSeconds: lockedUntil > now ? Math.ceil((lockedUntil - now) / 1000) : 0,
      };
    } catch (e) {
      return { attempts: 0, lockedUntil: 0, remainingSeconds: 0 };
    }
  }

  function recordFailedPinAttempt() {
    const maxAttempts = (cfg.auth && cfg.auth.maxAttempts) || 5;
    const lockoutSeconds = (cfg.auth && cfg.auth.lockoutSeconds) || 300;
    const cur = getLockoutInfo();
    const attempts = cur.attempts + 1;
    let lockedUntil = 0;
    if (attempts >= maxAttempts) {
      lockedUntil = Date.now() + lockoutSeconds * 1000;
    }
    localStorage.setItem(LOCKOUT_KEY, JSON.stringify({ attempts, lockedUntil }));
    return {
      attempts,
      remaining: Math.max(0, maxAttempts - attempts),
      locked: lockedUntil > 0,
      lockoutSeconds,
      signOutRecommended: lockedUntil > 0 && Boolean(cfg.auth && cfg.auth.signOutOnMaxLockout),
    };
  }

  function clearLockout() {
    localStorage.removeItem(LOCKOUT_KEY);
  }

  function getSheetsUrl() {
    const fromSettings = state.settings && state.settings.sheetsWebAppUrl;
    return String(fromSettings || (cfg.googleSheets && cfg.googleSheets.webAppUrl) || "").trim();
  }

  function initFirebase() {
    if (firebaseApp) return true;
    if (!window.firebase || !cfg.firebase || !cfg.firebase.apiKey) {
      syncStatus.firebaseError = "Firebase SDK or config missing";
      return false;
    }
    try {
      firebaseApp = window.firebase.apps.length
        ? window.firebase.app()
        : window.firebase.initializeApp(cfg.firebase);
      fbAuth = window.firebase.auth();
      fbDb = window.firebase.firestore();
      fbDb.enablePersistence({ synchronizeTabs: true }).catch(() => {
        // Persistence may fail in private browsing or multiple tabs; non-fatal.
      });

      fbAuth.onAuthStateChanged((user) => {
        syncStatus.userEmail = user ? user.email || "" : "";
        if (user) {
          attachFirestoreListeners();
        } else {
          detachFirestoreListeners();
          syncStatus.firebaseConnected = false;
        }
        notify();
        if (authChangeHandler) authChangeHandler(user);
      });
      return true;
    } catch (e) {
      syncStatus.firebaseError = String(e.message || e);
      return false;
    }
  }

  async function signInEmailPassword(email, password) {
    if (!initFirebase()) throw new Error("Firebase is not initialized.");
    const res = await fbAuth.signInWithEmailAndPassword(String(email || "").trim(), String(password || ""));
    return res.user;
  }

  async function signOutUser() {
    detachFirestoreListeners();
    if (fbAuth) await fbAuth.signOut();
    syncStatus.userEmail = "";
    syncStatus.firebaseConnected = false;
    notify();
  }

  function detachFirestoreListeners() {
    unsubs.forEach((fn) => {
      try {
        fn();
      } catch (e) {
        // ignore
      }
    });
    unsubs = [];
  }

  function attachFirestoreListeners() {
    detachFirestoreListeners();
    if (!fbDb || !fbAuth || !fbAuth.currentUser) return;

    COLLECTIONS.forEach((col) => {
      const unsub = fbDb.collection(col).onSnapshot(
        (snap) => {
          const remoteRecs = [];
          const remoteDel = {};
          snap.forEach((doc) => {
            const d = doc.data() || {};
            if (d._deleted) {
              remoteDel[doc.id] = { deletedAt: d.deletedAt || d.updatedAt || nowIso() };
            } else {
              remoteRecs.push({ ...d, id: doc.id });
            }
          });
          // Never blindly replace: merge by newest updatedAt + tombstones
          const merged = mergeRecords(state[col], remoteRecs, state.deletedIds[col], remoteDel);
          const next = {
            ...state,
            [col]: merged.records,
            deletedIds: { ...state.deletedIds, [col]: merged.deletedIds },
            lastSyncAt: nowIso(),
          };
          syncStatus.firebaseConnected = true;
          syncStatus.firebaseError = "";
          syncStatus.lastSyncAt = next.lastSyncAt;
          saveLocal(next);
        },
        (err) => {
          syncStatus.firebaseConnected = false;
          syncStatus.firebaseError = err && err.code === "permission-denied"
            ? "Access denied by firestore.rules allowlist."
            : String(err && err.message ? err.message : err);
          notify();
        }
      );
      unsubs.push(unsub);
    });

    const unsubCfg = fbDb
      .collection("config")
      .doc("app")
      .onSnapshot(
        (doc) => {
          if (!doc.exists) return;
          const d = doc.data() || {};
          const mergedSettings = mergeSettings(state.settings, d.settings || d);
          const mergedLog = mergeAuditLog(state.auditLog, d.auditLog || []);
          const next = {
            ...state,
            settings: mergedSettings,
            auditLog: mergedLog,
            lastSyncAt: nowIso(),
          };
          syncStatus.firebaseConnected = true;
          syncStatus.firebaseError = "";
          syncStatus.lastSyncAt = next.lastSyncAt;
          saveLocal(next);
        },
        (err) => {
          syncStatus.firebaseError = String(err && err.message ? err.message : err);
          notify();
        }
      );
    unsubs.push(unsubCfg);
  }

  async function pushRecordToFirestore(col, record) {
    if (!fbDb || !fbAuth || !fbAuth.currentUser || !record || !record.id) return false;
    try {
      await fbDb
        .collection(col)
        .doc(String(record.id))
        .set({ ...record, _deleted: false }, { merge: true });
      syncStatus.firebaseConnected = true;
      syncStatus.firebaseError = "";
      return true;
    } catch (e) {
      syncStatus.firebaseError = String(e.message || e);
      return false;
    }
  }

  async function pushTombstoneToFirestore(col, id, deletedAt) {
    if (!fbDb || !fbAuth || !fbAuth.currentUser || !id) return false;
    try {
      await fbDb
        .collection(col)
        .doc(String(id))
        .set({ id: String(id), _deleted: true, deletedAt, updatedAt: deletedAt }, { merge: true });
      return true;
    } catch (e) {
      syncStatus.firebaseError = String(e.message || e);
      return false;
    }
  }

  async function pushConfigToFirestore() {
    if (!fbDb || !fbAuth || !fbAuth.currentUser) return false;
    try {
      await fbDb
        .collection("config")
        .doc("app")
        .set(
          {
            settings: state.settings,
            auditLog: state.auditLog.slice(0, 200),
            updatedAt: nowIso(),
          },
          { merge: true }
        );
      return true;
    } catch (e) {
      syncStatus.firebaseError = String(e.message || e);
      return false;
    }
  }

  async function pushAllToFirestore() {
    if (!fbDb || !fbAuth || !fbAuth.currentUser) return false;
    const ops = [];
    COLLECTIONS.forEach((col) => {
      state[col].forEach((rec) => ops.push(pushRecordToFirestore(col, rec)));
      const del = state.deletedIds[col] || {};
      Object.keys(del).forEach((id) => {
        ops.push(pushTombstoneToFirestore(col, id, del[id].deletedAt));
      });
    });
    ops.push(pushConfigToFirestore());
    await Promise.allSettled(ops);
    return true;
  }

  async function syncWithSheets(options) {
    const opts = options || {};
    const url = getSheetsUrl();
    if (!url) {
      syncStatus.sheetsConnected = false;
      syncStatus.sheetsError = "";
      notify();
      return { ok: false, skipped: true, reason: "No Apps Script URL configured" };
    }
    if (!navigator.onLine) {
      syncStatus.online = false;
      notify();
      return { ok: false, skipped: true, reason: "Offline" };
    }
    const pin = getGsPin();
    if (!pin) {
      syncStatus.sheetsConnected = false;
      syncStatus.sheetsError = "Sheets sync PIN needed";
      notify();
      if (!opts.silentIfNoPin && needsGsPinHandler) needsGsPinHandler();
      return { ok: false, needsPin: true };
    }

    syncStatus.syncing = true;
    notify();

    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" }, // avoids CORS preflight on Apps Script
        body: JSON.stringify({
          action: "syncAll",
          pin,
          bills: state.bills,
          estimates: state.estimates,
          items: state.items,
          expenses: state.expenses,
          auditLog: state.auditLog.slice(0, 200),
          deletedIds: state.deletedIds,
          settings: state.settings,
        }),
      });
      const data = await resp.json();
      if (!data || !data.ok) {
        syncStatus.sheetsConnected = false;
        syncStatus.sheetsError = (data && data.error) || "Sheets sync failed";
        return { ok: false, error: syncStatus.sheetsError, locked: Boolean(data && data.locked) };
      }

      const remoteState = {
        bills: (data.bills && data.bills.records) || [],
        estimates: (data.estimates && data.estimates.records) || [],
        items: (data.items && data.items.records) || [],
        expenses: (data.expenses && data.expenses.records) || [],
        auditLog: (data.auditLog && data.auditLog.records) || [],
        deletedIds: {
          bills: (data.bills && data.bills.deletedIds) || {},
          estimates: (data.estimates && data.estimates.deletedIds) || {},
          items: (data.items && data.items.deletedIds) || {},
          expenses: (data.expenses && data.expenses.deletedIds) || {},
        },
        settings: data.settings || null,
      };
      const merged = mergeStates(state, remoteState, cfg);
      syncStatus.sheetsConnected = true;
      syncStatus.sheetsError = "";
      syncStatus.lastSyncAt = merged.lastSyncAt;
      saveLocal(merged);
      return { ok: true };
    } catch (e) {
      syncStatus.sheetsConnected = false;
      syncStatus.sheetsError = String(e.message || e);
      return { ok: false, error: syncStatus.sheetsError };
    } finally {
      syncStatus.syncing = false;
      notify();
    }
  }

  async function refreshAll(opts) {
    syncStatus.online = navigator.onLine;
    if (!navigator.onLine) {
      notify();
      return { ok: false, offline: true };
    }
    if (fbDb && fbAuth && fbAuth.currentUser) {
      // Pull one-shot fresh read and merge safely (never overwrite blindly)
      try {
        const remote = createEmptyState(cfg);
        await Promise.all(
          COLLECTIONS.map(async (col) => {
            const snap = await fbDb.collection(col).get({ source: "server" });
            snap.forEach((doc) => {
              const d = doc.data() || {};
              if (d._deleted) {
                remote.deletedIds[col][doc.id] = { deletedAt: d.deletedAt || d.updatedAt || nowIso() };
              } else {
                remote[col].push({ ...d, id: doc.id });
              }
            });
          })
        );
        const cfgDoc = await fbDb.collection("config").doc("app").get({ source: "server" });
        if (cfgDoc.exists) {
          const d = cfgDoc.data() || {};
          remote.settings = d.settings || d;
          remote.auditLog = d.auditLog || [];
        }
        const merged = mergeStates(state, remote, cfg);
        syncStatus.firebaseConnected = true;
        syncStatus.firebaseError = "";
        syncStatus.lastSyncAt = merged.lastSyncAt;
        saveLocal(merged);
      } catch (e) {
        syncStatus.firebaseError = String(e.message || e);
      }
    }
    return syncWithSheets(opts);
  }

  function addAuditEntry(action, entityType, entityId, summary) {
    const entry = {
      id: "log-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
      timestamp: nowIso(),
      actor: syncStatus.userEmail || "counter-device",
      action,
      entityType,
      entityId: String(entityId || ""),
      summary: String(summary || ""),
    };
    const nextLog = [entry, ...state.auditLog].slice(0, 500);
    return nextLog;
  }

  function upsertRecord(col, record, auditSummary, extraItemUpdates) {
    const ts = nowIso();
    const cleanRec = { ...record, updatedAt: ts };
    const existingIdx = state[col].findIndex((r) => r.id === cleanRec.id);
    const list = state[col].slice();
    if (existingIdx >= 0) list[existingIdx] = cleanRec;
    else list.unshift(cleanRec);

    const nextDel = { ...state.deletedIds[col] };
    delete nextDel[cleanRec.id];

    let nextItems = state.items;
    let changedItems = [];
    if (extraItemUpdates && extraItemUpdates.items) {
      nextItems = extraItemUpdates.items;
      changedItems = extraItemUpdates.changedItems || [];
    }

    const nextState = {
      ...state,
      [col]: list,
      items: col === "items" ? list : nextItems,
      deletedIds: { ...state.deletedIds, [col]: nextDel },
      auditLog: auditSummary
        ? addAuditEntry(existingIdx >= 0 ? "UPDATE" : "CREATE", col, cleanRec.id, auditSummary)
        : state.auditLog,
    };
    saveLocal(nextState);

    pushRecordToFirestore(col, cleanRec);
    changedItems.forEach((it) => pushRecordToFirestore("items", it));
    pushConfigToFirestore();
    syncWithSheets({ silentIfNoPin: true });
    return cleanRec;
  }

  function deleteRecord(col, id, auditSummary, extraItemUpdates) {
    const ts = nowIso();
    const nextDel = { ...state.deletedIds[col], [id]: { deletedAt: ts } };
    const nextList = state[col].filter((r) => r.id !== id);
    let nextItems = state.items;
    let changedItems = [];
    if (extraItemUpdates && extraItemUpdates.items) {
      nextItems = extraItemUpdates.items;
      changedItems = extraItemUpdates.changedItems || [];
    }

    const nextState = {
      ...state,
      [col]: nextList,
      items: col === "items" ? nextList : nextItems,
      deletedIds: { ...state.deletedIds, [col]: nextDel },
      auditLog: auditSummary ? addAuditEntry("DELETE", col, id, auditSummary) : state.auditLog,
    };
    saveLocal(nextState);

    pushTombstoneToFirestore(col, id, ts);
    changedItems.forEach((it) => pushRecordToFirestore("items", it));
    pushConfigToFirestore();
    syncWithSheets({ silentIfNoPin: true });
  }

  function updateSettings(partialSettings) {
    const nextSettings = {
      ...state.settings,
      ...partialSettings,
      updatedAt: nowIso(),
    };
    const nextState = {
      ...state,
      settings: nextSettings,
      auditLog: addAuditEntry("SETTINGS", "settings", "app", "Updated app settings"),
    };
    saveLocal(nextState);
    pushConfigToFirestore();
    syncWithSheets({ silentIfNoPin: true });
    return nextSettings;
  }

  /**
   * JSON Restore: ALWAYS merges with existing records, stamps fresh updatedAt
   * so restored records cleanly override older delete tombstones, and immediately
   * pushes to BOTH Firebase and Google Sheets.
   */
  async function restoreFromJson(parsed) {
    const ts = nowIso();
    const incoming = createEmptyState(cfg);
    COLLECTIONS.forEach((col) => {
      if (Array.isArray(parsed[col])) {
        incoming[col] = parsed[col]
          .filter((r) => r && r.id)
          .map((r) => ({ ...r, updatedAt: ts }));
      }
    });
    if (parsed.settings && typeof parsed.settings === "object") {
      incoming.settings = { ...parsed.settings, updatedAt: ts };
    }
    if (Array.isArray(parsed.auditLog)) {
      incoming.auditLog = parsed.auditLog;
    }

    const merged = mergeStates(state, incoming, cfg);
    merged.auditLog = addAuditEntry("RESTORE", "backup", "json", "Merged JSON backup restore");
    saveLocal(merged);

    await pushAllToFirestore();
    await syncWithSheets({ silentIfNoPin: false });
    return merged;
  }

  function exportJson() {
    return JSON.stringify(
      {
        app: "POPY ELECTRICALS",
        exportedAt: nowIso(),
        version: 1,
        ...state,
      },
      null,
      2
    );
  }

  function exportBillsCsv() {
    const headers = [
      "billNo",
      "date",
      "customerName",
      "customerPhone",
      "subtotal",
      "discountAmount",
      "taxEnabled",
      "cgst",
      "sgst",
      "total",
      "paidAmount",
      "balanceDue",
      "paymentMethod",
      "status",
      "note",
    ];
    return rowsToCsv(headers, state.bills);
  }

  function exportItemsCsv() {
    const headers = ["sku", "name", "category", "unit", "mrp", "price", "stock", "lowStock", "gstRate"];
    return rowsToCsv(headers, state.items);
  }

  function exportExpensesCsv() {
    const headers = ["date", "category", "title", "amount", "paymentMethod", "note"];
    return rowsToCsv(headers, state.expenses);
  }

  window.addEventListener("online", () => {
    syncStatus.online = true;
    notify();
    refreshAll({ silentIfNoPin: true });
  });
  window.addEventListener("offline", () => {
    syncStatus.online = false;
    notify();
  });

  window.POPY_DB = {
    ...pureApi,
    getState: () => state,
    getStatus: () => ({ ...syncStatus }),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onNeedsGsPin: (fn) => {
      needsGsPinHandler = fn;
    },
    onAuthChange: (fn) => {
      authChangeHandler = fn;
    },
    initFirebase,
    signInEmailPassword,
    signOutUser,
    getGsPin,
    setGsPin,
    getEffectivePinHash,
    setLocalDevicePin,
    verifyDevicePin,
    getLockoutInfo,
    recordFailedPinAttempt,
    clearLockout,
    getSheetsUrl,
    upsertRecord,
    deleteRecord,
    updateSettings,
    refreshAll,
    syncWithSheets,
    pushAllToFirestore,
    restoreFromJson,
    exportJson,
    exportBillsCsv,
    exportItemsCsv,
    exportExpensesCsv,
    sha256Hex,
  };
})(typeof window !== "undefined" ? window : globalThis);
