/**
 * POPY ELECTRICALS — Triple-Layer Data-Safety & Sync Engine (v2)
 * Layer 1: LocalStorage (instant offline cache + CSV/JSON export & restore)
 * Layer 2: Firebase Firestore (Email/Password Auth + offline persistence + real-time merge)
 * Layer 3: Google Sheets + Google Drive via Apps Script (upsert by ID + TEAM_PIN + photo upload)
 */
(function (root) {
  "use strict";

  const STORAGE_KEY = "popy_electricals_state_v1";
  const GS_PIN_KEY = "popy_electricals_gs_pin_v1";
  const LOCAL_PIN_HASH_KEY = "popy_electricals_device_pin_hash_v1";
  const LOCKOUT_KEY = "popy_electricals_lockout_v1";
  const COLLECTIONS = ["bills", "estimates", "purchases", "items", "expenses", "suppliers", "customers", "payments"];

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

  function buildItemsSummary(items) {
    return (Array.isArray(items) ? items : [])
      .filter((l) => l && l.name)
      .map((l) => {
        const war = l.warranty ? ` [${l.warranty}]` : "";
        return `${l.name} x${Number(l.qty || 0)} @₹${Number(l.price || 0)}${war}`;
      })
      .join(" | ");
  }

  function localDateStr(dt) {
    const d = dt ? new Date(dt) : new Date();
    if (Number.isNaN(d.getTime())) return "";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function computeWarrantyUntil(dateStr, warrantyCode) {
    if (!warrantyCode || !dateStr) return "";
    const m = String(warrantyCode).trim().toLowerCase().match(/^(\d+)\s*([my])$/);
    if (!m) return "";
    const amount = parseInt(m[1], 10);
    const unit = m[2];
    const cleanDate = String(dateStr).slice(0, 10);
    const d = new Date(cleanDate + "T00:00:00Z");
    if (Number.isNaN(d.getTime())) return "";
    if (unit === "y") d.setUTCFullYear(d.getUTCFullYear() + amount);
    else d.setUTCMonth(d.getUTCMonth() + amount);
    return d.toISOString().slice(0, 10);
  }

  function mergeTombstones(localMap, remoteMap) {
    const out = {};
    const a = localMap && typeof localMap === "object" ? localMap : {};
    const b = remoteMap && typeof remoteMap === "object" ? remoteMap : {};
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    keys.forEach((id) => {
      const maxTs = Math.max(getDeletedTs(a[id]), getDeletedTs(b[id]));
      if (maxTs > 0) out[id] = { deletedAt: new Date(maxTs).toISOString() };
    });
    return out;
  }

  /**
   * Smart normalizer for messy imported Sheet rows:
   * - If `name` is empty and `id` holds the item name (e.g. "SUJATA-SUPERMIX MIXI"), copy to `name`.
   * - If `price` is 0 and `sku` holds a price string (e.g. "INR 6600.00"), extract numeric price & clear `sku`.
   */
  function normalizeItemRecord(raw) {
    if (!raw || typeof raw !== "object") return raw;
    const rec = { ...raw };
    const idStr = String(rec.id || "").trim();
    const nameStr = String(rec.name || "").trim();
    const skuStr = String(rec.sku || "").trim();
    let price = Number(rec.price || 0);
    let mrp = Number(rec.mrp || 0);

    // If name is blank and id looks like a real product name, use id (or id + name if name had extra note)
    if (!nameStr && idStr && !/^sheet-|^item-/i.test(idStr)) {
      rec.name = idStr;
    } else if (nameStr && idStr && !/^sheet-|^item-/i.test(idStr) && nameStr.length < 40 && /^[\w\s\-.()/&+]+$/.test(idStr)) {
      // Combine only when sheet had a split name like id="CABLE" + name="1.5mm"
      if (skuStr.match(/^(?:INR|RS\.?|₹)\s*[\d,]/i) && !nameStr.toLowerCase().includes(idStr.toLowerCase())) {
        rec.name = (idStr + " " + nameStr).trim();
      }
    }

    // Parse price stuck in `sku` column (e.g. "INR 6600.00")
    const priceMatch = skuStr.match(/^(?:INR|RS\.?|₹)\s*([\d,]+(?:\.\d+)?)$/i);
    if (priceMatch) {
      const parsed = Number(priceMatch[1].replace(/,/g, ""));
      if (Number.isFinite(parsed) && parsed > 0) {
        if (price <= 0) price = parsed;
        if (mrp <= 0) mrp = parsed;
      }
      rec.sku = "";
    }

    // Properly migrate legacy `sku` -> `hsn` when `hsn` is empty (after stripping INR price strings)
    const rawHsn = String(rec.hsn || "").trim();
    const cleanSku = String(rec.sku || "").trim();
    rec.hsn = rawHsn || cleanSku || "";
    rec.sku = cleanSku;

    rec.price = price;
    rec.mrp = mrp;
    if (!rec.unit) rec.unit = "pcs";
    if (!rec.category) rec.category = "General";
    return rec;
  }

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
      } else if (ts === prev._ts) {
        const score = (o) => Object.keys(o).reduce((n, k) => n + (k !== "_ts" && o[k] !== "" && o[k] !== null && o[k] !== undefined ? 1 : 0), 0);
        if (score(rec) > score(prev)) byId.set(id, { ...prev, ...rec, id, _ts: ts });
      }
    };
    (Array.isArray(localList) ? localList : []).forEach(consider);
    (Array.isArray(remoteList) ? remoteList : []).forEach(consider);

    const merged = [];
    byId.forEach((rec, id) => {
      const delTs = getDeletedTs(deletedIds[id]);
      if (delTs > 0) {
        if (rec._ts > delTs) delete deletedIds[id];
        else return;
      }
      const clean = { ...rec };
      delete clean._ts;
      merged.push(clean);
    });
    merged.sort((a, b) => parseTs(b.updatedAt || b.date || b.createdAt) - parseTs(a.updatedAt || a.date || a.createdAt));
    return { records: merged, deletedIds };
  }

  function mergeAuditLog(localLog, remoteLog) {
    const byId = new Map();
    const add = (entry) => {
      if (!entry || !entry.id) return;
      byId.set(String(entry.id), entry);
    };
    (Array.isArray(localLog) ? localLog : []).forEach(add);
    (Array.isArray(remoteLog) ? remoteLog : []).forEach(add);
    return Array.from(byId.values())
      .sort((a, b) => parseTs(b.timestamp) - parseTs(a.timestamp))
      .slice(0, 500);
  }

  function mergeSettings(localSettings, remoteSettings) {
    const a = localSettings && typeof localSettings === "object" ? localSettings : null;
    const b = remoteSettings && typeof remoteSettings === "object" ? remoteSettings : null;
    if (!a && !b) return {};
    if (!b) return { ...a };
    if (!a) return { ...b };
    return parseTs(b.updatedAt) > parseTs(a.updatedAt)
      ? { ...a, ...b, sheetsWebAppUrl: b.sheetsWebAppUrl || a.sheetsWebAppUrl || "" }
      : { ...b, ...a, sheetsWebAppUrl: a.sheetsWebAppUrl || b.sheetsWebAppUrl || "" };
  }

  // Sale Bill stock delta: positive = deduct from stock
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
    addQty(previousBill, -1);
    addQty(nextBill, +1);
    return deltas;
  }

  // Purchase Bill stock delta: negative = ADD to stock (since applyStockDeltas subtracts delta)
  function computePurchaseStockDeltas(previousPurchase, nextPurchase) {
    const saleEquivalent = computeStockDeltas(previousPurchase, nextPurchase);
    const out = {};
    Object.keys(saleEquivalent).forEach((k) => {
      out[k] = -saleEquivalent[k];
    });
    return out;
  }

  function applyStockDeltas(items, deltas, stamp) {
    const ts = stamp || nowIso();
    const list = Array.isArray(items) ? items : [];
    const changed = [];
    const updated = list.map((item) => {
      const delta = Number(deltas && deltas[item.id] ? deltas[item.id] : 0);
      if (!delta) return item;
      const nextStock = Math.round((Number(item.stock || 0) - delta) * 1000) / 1000;
      const nextItem = { ...item, stock: nextStock, updatedAt: ts };
      changed.push(nextItem);
      return nextItem;
    });
    return { items: updated, changedItems: changed };
  }

  /**
   * Smart Low-Stock Reorder ranking: ranks low-stock items by highest sales velocity
   * in the last `days` (default 30 days).
   */
  function rankLowStockItems(items, bills, days) {
    const windowDays = Number(days || 30);
    const cutoff = Date.now() - windowDays * 86400000;
    const soldMap = {};
    (Array.isArray(bills) ? bills : []).forEach((b) => {
      if (!b || b.status === "Cancelled") return;
      const t = parseTs(b.date || b.updatedAt);
      if (t && t < cutoff) return;
      (b.items || []).forEach((l) => {
        if (!l || !l.itemId) return;
        soldMap[l.itemId] = (soldMap[l.itemId] || 0) + Number(l.qty || 0);
      });
    });

    return (Array.isArray(items) ? items : [])
      .map((it) => {
        const stock = Number(it.stock || 0);
        const lowStock = Number(it.lowStock || 0);
        const sold30 = Math.round((soldMap[it.id] || 0) * 100) / 100;
        // Bug Fix v5: Don't falsely flag 403 un-configured items with stock=0 & lowStock=0!
        const isLow = stock < 0 || (lowStock > 0 && stock <= lowStock);
        const isFastDepleting = sold30 > 0 && stock <= sold30;
        const target = Math.max(lowStock * 2, sold30);
        const suggestedQty = Math.max(0, Math.ceil(target - stock));
        const priority = isLow && sold30 > 0 ? "Urgent" : isLow ? "Reorder" : isFastDepleting ? "Watch" : "";
        return { ...it, sold30, isLow, suggestedQty, priority };
      })
      .filter((x) => x.isLow || x.priority === "Watch")
      .sort((a, b) => {
        const rank = { Urgent: 0, Reorder: 1, Watch: 2 };
        const diff = (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3);
        if (diff !== 0) return diff;
        if (b.sold30 !== a.sold30) return b.sold30 - a.sold30;
        return Number(a.stock || 0) - Number(b.stock || 0);
      });
  }

  /**
   * Convert a rupee amount into Indian English words (e.g. 3080 -> "Rupees Three Thousand Eighty Only").
   */
  function numberToIndianWords(amount) {
    const num = Math.round(Number(amount || 0));
    if (!Number.isFinite(num) || num <= 0) return "Rupees Zero Only";
    const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
    const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
    const twoDigits = (n) => (n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : ""));
    const threeDigits = (n) => {
      const h = Math.floor(n / 100);
      const r = n % 100;
      return (h ? ones[h] + " Hundred" + (r ? " " : "") : "") + (r ? twoDigits(r) : "");
    };
    let n = num;
    const parts = [];
    const crore = Math.floor(n / 10000000); n %= 10000000;
    const lakh = Math.floor(n / 100000); n %= 100000;
    const thousand = Math.floor(n / 1000); n %= 1000;
    if (crore) parts.push(threeDigits(crore) + " Crore");
    if (lakh) parts.push(twoDigits(lakh) + " Lakh");
    if (thousand) parts.push(twoDigits(thousand) + " Thousand");
    if (n) parts.push(threeDigits(n));
    return "Rupees " + parts.join(" ") + " Only";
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
      purchasePrefix: "PUR",
      defaultNote: b.defaultNote || "Thank you for shopping with POPY ELECTRICALS. We appreciate your business! Regards.",
      billRegards: "Thank you for shopping with POPY ELECTRICALS. We appreciate your business! Regards.",
      estimateRegards: "Thank you for inquiring with POPY ELECTRICALS. Prices are subject to stock availability. Looking forward to serving you!",
      receiptRegards: "Thank you for your payment! Received with thanks — POPY ELECTRICALS.",
      purchaseNote: "Verified against supplier invoice & stock received.",
      businessEmail: "popyelectricals@gmail.com",
      businessWebsite: "",
      businessState: "32-Kerala",
      gstin: "",
      termsText: "Goods once sold will be exchanged within 7 days with original bill. Warranty as per manufacturer terms.",
      // v6 Feature Toggles (all switchable anytime in Settings!)
      enableCreditLimitWarning: true,
      enableLastPriceMemory: true,
      enableCommissionTracker: true,
      enableStatementShare: true,
      enablePaymentReceipt: true,
      defaultEstimateHidePrices: false,
      defaultLowStock: 5,
      defaultTaxMode: "exclusive", // "exclusive" (Without GST) | "inclusive" (With GST inside price)
      taxEnabled: Boolean(t.enabled),
      gstRate: Number(t.gstRate || 18),
      upiId: p.upiId || "",
      upiName: p.upiName || b.name || "POPY ELECTRICALS",
      googleReviewUrl: p.googleReviewUrl || "",
      updatedAt: "1970-01-01T00:00:00.000Z",
    };
  }

  const BIN_RETENTION_MS = 30 * 86400000; // 30 days

  function purgeExpiredBin(binList, nowMs) {
    const now = nowMs || Date.now();
    return (Array.isArray(binList) ? binList : []).filter((entry) => {
      if (!entry || !entry.deletedAt) return false;
      const t = parseTs(entry.deletedAt);
      return t > 0 && now - t <= BIN_RETENTION_MS;
    });
  }

  /**
   * Pure tax calculation supporting BOTH Exclusive (adds GST on top)
   * and Inclusive (GST already included inside price — Grand Total stays exact!).
   */
  function computeTaxSplit(amountAfterDiscount, gstRate, taxEnabled, taxMode) {
    const base = Math.max(0, Number(amountAfterDiscount || 0));
    if (!taxEnabled || Number(gstRate || 0) <= 0) {
      return { taxable: Math.round(base * 100) / 100, gstRate: 0, cgst: 0, sgst: 0, total: Math.round(base * 100) / 100, taxMode: taxMode || "exclusive" };
    }
    const rate = Math.max(0, Number(gstRate || 0));
    if (taxMode === "inclusive") {
      const taxable = Math.round((base / (1 + rate / 100)) * 100) / 100;
      const taxTotal = Math.round((base - taxable) * 100) / 100;
      const cgst = Math.round((taxTotal / 2) * 100) / 100;
      const sgst = Math.round((taxTotal - cgst) * 100) / 100;
      return { taxable, gstRate: rate, cgst, sgst, total: Math.round(base * 100) / 100, taxMode: "inclusive" };
    }
    const taxTotal = Math.round(((base * rate) / 100) * 100) / 100;
    const cgst = Math.round((taxTotal / 2) * 100) / 100;
    const sgst = Math.round((taxTotal - cgst) * 100) / 100;
    return { taxable: Math.round(base * 100) / 100, gstRate: rate, cgst, sgst, total: Math.round((base + taxTotal) * 100) / 100, taxMode: "exclusive" };
  }

  /**
   * Estimate live storage & quota usage across LocalStorage, Firestore, Sheets & Drive.
   */
  function computeUsageStats(appState) {
    const st = appState || {};
    const cols = ["bills", "estimates", "purchases", "items", "expenses", "suppliers", "customers", "payments"];
    let totalDocs = 0;
    let totalRows = 0;
    const photoSet = new Set();
    cols.forEach((c) => {
      const arr = Array.isArray(st[c]) ? st[c] : [];
      totalDocs += arr.length;
      totalRows += arr.length + 1; // + header row
      arr.forEach((rec) => {
        normalizePhotos(rec).forEach((u) => photoSet.add(u));
      });
    });
    const jsonBytes = JSON.stringify(st).length;
    const localKb = Math.round((jsonBytes / 1024) * 10) / 10;
    const sheetsCells = totalRows * 24;
    const photoCount = photoSet.size;
    const driveMb = Math.round(photoCount * 0.12 * 10) / 10; // ~120 KB avg compressed JPEG
    return {
      totalDocs,
      localKb,
      localLimitKb: 5120,
      localPct: Math.min(100, Math.round((localKb / 5120) * 100)),
      localEngine: "LocalStorage + IndexedDB",
      firestoreDocs: totalDocs + (st.auditLog || []).length + 2,
      firestoreEstKb: localKb,
      firestoreLimitMb: 1024,
      sheetsRows: totalRows,
      sheetsCells,
      sheetsLimitCells: 10000000,
      photoCount,
      driveEstMb: driveMb,
      driveLimitGb: 15,
    };
  }

  function createEmptyState(cfg) {
    return {
      bills: [],
      estimates: [],
      purchases: [],
      items: [],
      expenses: [],
      suppliers: [],
      customers: [],
      payments: [],
      recycleBin: [],
      auditLog: [],
      deletedIds: { bills: {}, estimates: {}, purchases: {}, items: {}, expenses: {}, suppliers: {}, customers: {}, payments: {} },
      settings: defaultSettingsFromConfig(cfg),
      lastSyncAt: null,
      lastFirestoreSyncAt: null,
      lastSheetsSyncAt: null,
    };
  }

  function normalizeState(raw, cfg) {
    const base = createEmptyState(cfg);
    if (!raw || typeof raw !== "object") return base;
    const del = raw.deletedIds && typeof raw.deletedIds === "object" ? raw.deletedIds : {};
    return {
      bills: Array.isArray(raw.bills) ? raw.bills : [],
      estimates: Array.isArray(raw.estimates) ? raw.estimates : [],
      purchases: Array.isArray(raw.purchases) ? raw.purchases : [],
      items: Array.isArray(raw.items) ? raw.items : [],
      expenses: Array.isArray(raw.expenses) ? raw.expenses : [],
      suppliers: Array.isArray(raw.suppliers) ? raw.suppliers : [],
      customers: Array.isArray(raw.customers) ? raw.customers : [],
      payments: Array.isArray(raw.payments) ? raw.payments : [],
      recycleBin: purgeExpiredBin(raw.recycleBin),
      auditLog: Array.isArray(raw.auditLog) ? raw.auditLog : [],
      deletedIds: {
        bills: del.bills && typeof del.bills === "object" ? del.bills : {},
        estimates: del.estimates && typeof del.estimates === "object" ? del.estimates : {},
        purchases: del.purchases && typeof del.purchases === "object" ? del.purchases : {},
        items: del.items && typeof del.items === "object" ? del.items : {},
        expenses: del.expenses && typeof del.expenses === "object" ? del.expenses : {},
        suppliers: del.suppliers && typeof del.suppliers === "object" ? del.suppliers : {},
        customers: del.customers && typeof del.customers === "object" ? del.customers : {},
        payments: del.payments && typeof del.payments === "object" ? del.payments : {},
      },
      settings: {
        ...base.settings,
        ...(raw.settings && typeof raw.settings === "object" ? raw.settings : {}),
      },
      lastSyncAt: raw.lastSyncAt || null,
      lastFirestoreSyncAt: raw.lastFirestoreSyncAt || null,
      lastSheetsSyncAt: raw.lastSheetsSyncAt || null,
    };
  }

  /**
   * Filter records & tombstones changed since sinceMs (for fast Smart Delta Sync).
   */
  function filterDelta(records, deletedMap, sinceMs) {
    const recs = Array.isArray(records) ? records : [];
    const del = deletedMap && typeof deletedMap === "object" ? deletedMap : {};
    if (!sinceMs || sinceMs <= 0) return { records: recs, deletedIds: del };
    const outRecs = recs.filter((r) => parseTs(r && r.updatedAt) >= sinceMs);
    const outDel = {};
    Object.keys(del).forEach((id) => {
      if (parseTs(del[id] && del[id].deletedAt) >= sinceMs) outDel[id] = del[id];
    });
    return { records: outRecs, deletedIds: outDel };
  }

  /**
   * Compute full chronological running ledger for a Supplier or Buyer (Customer).
   * Matches by stable partyId first, falling back to normalized 10-digit phone or exact name.
   */
  function computePartyLedger(party, partyType, appState) {
    const isSup = partyType === "supplier";
    const st = appState || {};
    const phoneDigits = (p) => {
      const d = String(p || "").replace(/\D/g, "");
      return d.length >= 10 ? d.slice(-10) : "";
    };
    const pId = party && party.id ? String(party.id) : "";
    const pPhone = phoneDigits(party && party.phone);
    const pName = String((party && party.name) || "").trim().toLowerCase();

    const matchesDoc = (doc, idField, nameField, phoneField) => {
      if (!doc || doc.status === "Cancelled") return false;
      if (pId && doc[idField] && String(doc[idField]) === pId) return true;
      const dPhone = phoneDigits(doc[phoneField]);
      if (pPhone && dPhone && pPhone === dPhone) return true;
      if (!doc[idField] && !dPhone && pName && String(doc[nameField] || "").trim().toLowerCase() === pName) return true;
      return false;
    };

    const docs = (isSup ? st.purchases : st.bills) || [];
    const matchedDocs = docs.filter((d) =>
      matchesDoc(d, isSup ? "supplierId" : "customerId", isSup ? "supplierName" : "customerName", isSup ? "supplierPhone" : "customerPhone")
    );

    const standalonePays = (st.payments || []).filter((pay) => {
      if (!pay || pay.partyType !== partyType) return false;
      if (pId && pay.partyId && String(pay.partyId) === pId) return true;
      if (!pay.partyId && pName && String(pay.partyName || "").trim().toLowerCase() === pName) return true;
      return false;
    });

    const events = [];
    const opening = Number((party && party.openingBalance) || 0);
    if (opening > 0) {
      events.push({
        kind: "opening",
        date: "0000-00-00",
        sortTs: 0,
        title: "Opening Balance",
        debit: opening,
        credit: 0,
        ref: null,
      });
    }

    let totalBilled = opening;
    let totalPaid = 0;
    let totalCommission = 0;

    matchedDocs.forEach((doc) => {
      const no = isSup ? doc.purchaseNo : doc.billNo;
      const amt = Number(doc.total || 0);
      totalBilled += amt;
      totalCommission += Number(doc.commissionAmount || 0);
      events.push({
        kind: isSup ? "purchase" : "bill",
        date: String(doc.date || ""),
        sortTs: parseTs(doc.date || doc.updatedAt),
        title: `${isSup ? "Purchase" : "Bill"} #${no}`,
        debit: amt,
        credit: 0,
        doc,
      });
      const billPaid = Number(doc.paidAmount || 0);
      if (billPaid > 0) {
        totalPaid += billPaid;
        events.push({
          kind: "bill_payment",
          date: String(doc.date || ""),
          sortTs: parseTs(doc.date || doc.updatedAt) + 1,
          title: `Paid on #${no} (${doc.paymentMethod || "Cash"})`,
          debit: 0,
          credit: billPaid,
          doc,
        });
      }
    });

    standalonePays.forEach((pay) => {
      const amt = Number(pay.amount || 0);
      // Only add unallocated remainder to totalPaid so FIFO-allocated bill payments are NEVER double-counted!
      const allocated = Number(pay.allocatedAmount || 0);
      const unalloc = Math.max(0, Math.round((amt - allocated) * 100) / 100);
      totalPaid += unalloc;
      events.push({
        kind: "payment",
        date: String(pay.date || ""),
        sortTs: parseTs(pay.date || pay.updatedAt) + 2,
        title: `Payment (${pay.method || "Cash"})${pay.reference ? " · Ref: " + pay.reference : ""}${allocated > 0 ? " (applied to bills)" : ""}`,
        debit: 0,
        credit: unalloc,
        displayCredit: amt,
        payment: pay,
      });
    });

    events.sort((a, b) => a.sortTs - b.sortTs);
    let running = 0;
    const timeline = events.map((ev) => {
      running = Math.round((running + ev.debit - ev.credit) * 100) / 100;
      return { ...ev, runningBalance: running };
    });

    return {
      openingBalance: opening,
      totalBilled: Math.round(totalBilled * 100) / 100,
      totalPaid: Math.round(totalPaid * 100) / 100,
      totalCommission: Math.round(totalCommission * 100) / 100,
      balanceDue: Math.round((totalBilled - totalPaid) * 100) / 100,
      docCount: matchedDocs.length,
      paymentCount: standalonePays.length,
      timeline,
    };
  }

  /**
   * 3-tier word-level alphabetical search sort:
   *  Tier 0: full name starts with query
   *  Tier 1: any subsequent word (2nd, 3rd, etc.) starts with query
   *  Tier 2: contains query anywhere else
   * Within each tier, strict alphabetical A -> Z.
   */
  function sortSearchAlpha(list, query, nameFn) {
    const q = String(query || "").trim().toLowerCase();
    const getName = typeof nameFn === "function" ? nameFn : (x) => (x && x.name) || "";
    const tierOf = (lower) => {
      if (!q) return 0;
      if (lower.startsWith(q)) return 0;
      const words = lower.split(/[\s\-_/.,()]+/).filter(Boolean);
      for (let i = 1; i < words.length; i++) {
        if (words[i].startsWith(q)) return 1;
      }
      return 2;
    };
    return (Array.isArray(list) ? list : []).slice().sort((a, b) => {
      const na = String(getName(a) || "").trim();
      const nb = String(getName(b) || "").trim();
      const ta = tierOf(na.toLowerCase());
      const tb = tierOf(nb.toLowerCase());
      if (ta !== tb) return ta - tb;
      return na.localeCompare(nb, "en", { sensitivity: "base", numeric: true });
    });
  }

  /**
   * Unified single-source-of-truth financial summary (Cash-Drawer Basis for Collections!).
   * - Bill-time initial payments count on `bill.date` (minus any FIFO `allocatedFromPayments`).
   * - Standalone `payments` (incl. FIFO payments for old bills!) count on `payment.date`.
   * - Opening balances from Customers/Suppliers are included in total Receivables / Payables.
   * - Also calculates `grossSalesProfit` = sum((line.price - item.purchasePrice) * qty) for sales in range!
   */
  function computeFinancialSummary(appState, fromDate, toDate) {
    const st = appState || {};
    const from = fromDate || "0000-01-01";
    const to = toDate || "9999-12-31";
    const inRange = (d) => {
      const ds = String(d || "").slice(0, 10);
      return ds >= from && ds <= to;
    };

    const bills = (st.bills || []).filter((b) => b && b.status !== "Cancelled" && inRange(b.date));
    const purchases = (st.purchases || []).filter((p) => p && p.status !== "Cancelled" && inRange(p.date));
    const expenses = (st.expenses || []).filter((e) => e && inRange(e.date));
    const payments = (st.payments || []).filter((p) => p && inRange(p.date));
    const itemCostMap = new Map();
    (st.items || []).forEach((it) => {
      if (it && it.id && Number(it.purchasePrice || 0) > 0) {
        itemCostMap.set(it.id, Number(it.purchasePrice));
      }
    });

    const salesBilled = bills.reduce((s, b) => s + Number(b.total || 0), 0);
    const salesCgst = bills.reduce((s, b) => s + Number(b.cgst || 0), 0);
    const salesSgst = bills.reduce((s, b) => s + Number(b.sgst || 0), 0);

    // True gross profit margin from items sold in this period (only for lines with known purchase cost)
    let grossSalesProfit = 0;
    let costedLines = 0;
    bills.forEach((b) => {
      (b.items || []).forEach((l) => {
        if (!l) return;
        const unitCost = Number(l.purchasePrice || (l.itemId ? itemCostMap.get(l.itemId) : 0) || 0);
        if (unitCost > 0) {
          costedLines++;
          grossSalesProfit += (Number(l.price || 0) - unitCost) * Number(l.qty || 0);
        }
      });
    });

    // Bill-time payments ONLY (subtract FIFO amounts already tracked on standalone `payments`!)
    let billCash = 0;
    let billUpi = 0;
    let billDirectPaid = 0;
    let billFifoPaidAll = 0;
    bills.forEach((b) => {
      const fifo = Number(b.allocatedFromPayments || 0);
      const fifoCash = Number(b.fifoCash || 0);
      const fifoUpi = Number(b.fifoUpi || 0);
      const hasSplit = b.cashPaid !== undefined || b.upiPaid !== undefined;
      const c = Math.max(0, (hasSplit ? Number(b.cashPaid || 0) : (b.paymentMethod === "Cash" ? Number(b.paidAmount || 0) : 0)) - fifoCash);
      const u = Math.max(0, (hasSplit ? Number(b.upiPaid || 0) : (b.paymentMethod === "UPI" ? Number(b.paidAmount || 0) : 0)) - fifoUpi);
      const totalPaidOnBill = Number(b.paidAmount || (c + u) || 0);
      const directPaid = Math.max(0, totalPaidOnBill - fifo);
      billCash += c;
      billUpi += u;
      billDirectPaid += directPaid;
      billFifoPaidAll += fifo;
    });

    // Standalone payments count on THEIR OWN `payment.date` (cash-drawer accuracy!)
    let custStandalonePaid = 0;
    let custStandaloneCash = 0;
    let custStandaloneUpi = 0;
    let supStandalonePaid = 0;
    payments.forEach((p) => {
      const amt = Number(p.amount || 0);
      if (amt <= 0) return;
      if (p.partyType === "supplier") {
        supStandalonePaid += amt;
      } else {
        custStandalonePaid += amt;
        if (p.method === "Cash") custStandaloneCash += amt;
        else if (p.method === "UPI") custStandaloneUpi += amt;
      }
    });

    const isAllTime = from === "0000-01-01" && to === "9999-12-31";
    const custOpening = isAllTime ? (st.customers || []).reduce((s, c) => s + Number((c && c.openingBalance) || 0), 0) : 0;
    const supOpening = isAllTime ? (st.suppliers || []).reduce((s, c) => s + Number((c && c.openingBalance) || 0), 0) : 0;

    const salesCollected = Math.round((billDirectPaid + custStandalonePaid) * 100) / 100;
    const cashCollected = Math.round((billCash + custStandaloneCash) * 100) / 100;
    const upiCollected = Math.round((billUpi + custStandaloneUpi) * 100) / 100;
    const bankChequeCollected = Math.max(0, Math.round((salesCollected - cashCollected - upiCollected) * 100) / 100);
    const docDue = (doc) => {
      if (doc.balanceDue !== undefined && doc.balanceDue !== null && doc.balanceDue !== "") return Math.max(0, Number(doc.balanceDue || 0));
      return Math.max(0, Number(doc.total || 0) - Number(doc.paidAmount || 0));
    };
    const custUnallocPaid = payments.reduce((s, p) => {
      if (p.partyType === "supplier") return s;
      const amt = Number(p.amount || 0);
      const alloc = Number(p.allocatedAmount || 0);
      return s + Math.max(0, amt - alloc);
    }, 0);
    const supUnallocPaid = payments.reduce((s, p) => {
      if (p.partyType !== "supplier") return s;
      const amt = Number(p.amount || 0);
      const alloc = Number(p.allocatedAmount || 0);
      return s + Math.max(0, amt - alloc);
    }, 0);
    const billDueSum = (st.bills || []).filter((b) => b && b.status !== "Cancelled").reduce((s, b) => s + docDue(b), 0);
    const periodBillDue = bills.reduce((s, b) => s + docDue(b), 0);
    const receivables = Math.max(0, Math.round(((isAllTime ? billDueSum + custOpening : periodBillDue) - custUnallocPaid) * 100) / 100);

    const purTotal = purchases.reduce((s, p) => s + Number(p.total || 0), 0);
    let purDirectPaid = 0;
    purchases.forEach((p) => {
      purDirectPaid += Math.max(0, Number(p.paidAmount || 0) - Number(p.allocatedFromPayments || 0));
    });
    const purPaid = Math.round((purDirectPaid + supStandalonePaid) * 100) / 100;
    const purGst = purchases.reduce((s, p) => s + Number(p.cgst || 0) + Number(p.sgst || 0), 0);
    const purDueSum = (st.purchases || []).filter((p) => p && p.status !== "Cancelled").reduce((s, p) => s + docDue(p), 0);
    const periodPurDue = purchases.reduce((s, p) => s + docDue(p), 0);
    const supplierPayable = Math.max(0, Math.round(((isAllTime ? purDueSum + supOpening : periodPurDue) - supUnallocPaid) * 100) / 100);

    const expTotal = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
    const netProfitCash = Math.round((salesCollected - purPaid - expTotal) * 100) / 100;
    const netProfitBilled = Math.round((salesBilled - purTotal - expTotal) * 100) / 100;

    return {
      billsCount: bills.length,
      purchasesCount: purchases.length,
      expensesCount: expenses.length,
      salesBilled: Math.round(salesBilled * 100) / 100,
      salesCollected,
      cashCollected,
      upiCollected,
      bankChequeCollected,
      receivables: Math.max(0, receivables),
      grossSalesProfit: Math.round(grossSalesProfit * 100) / 100,
      costedLines,
      salesCgst: Math.round(salesCgst * 100) / 100,
      salesSgst: Math.round(salesSgst * 100) / 100,
      purTotal: Math.round(purTotal * 100) / 100,
      purPaid,
      purGst: Math.round(purGst * 100) / 100,
      supplierPayable: Math.max(0, supplierPayable),
      expTotal: Math.round(expTotal * 100) / 100,
      netProfitCash,
      netProfitBilled,
    };
  }

  /**
   * Backward-compatible multi-photo list helper.
   */
  function normalizePhotos(rec) {
    const arr = Array.isArray(rec && rec.photoUrls) ? rec.photoUrls.filter(Boolean) : [];
    const single = rec && rec.photoUrl ? String(rec.photoUrl).trim() : "";
    if (single && !arr.includes(single)) arr.unshift(single);
    return arr;
  }

  /**
   * When a Bill or Purchase is cancelled or deleted, remove ONLY the allocation
   * pointing to `docId` — NEVER reduce `pay.amount` (preserves customer's advance/credit!)
   * and ALWAYS stamp `updatedAt` so cloud sync persists the change.
   */
  function cleanupPaymentsForDoc(docId, appState) {
    const id = String(docId || "");
    if (!id) return { updatedPayments: [], deletedPaymentIds: [] };
    const ts = nowIso();
    const updatedPayments = [];
    const deletedPaymentIds = [];
    ((appState && appState.payments) || []).forEach((pay) => {
      if (!pay || !Array.isArray(pay.allocations) || !pay.allocations.length) return;
      const had = pay.allocations.some((a) => a && String(a.docId) === id);
      if (!had) return;
      const remaining = pay.allocations.filter((a) => a && String(a.docId) !== id);
      const nextAlloc = Math.round(remaining.reduce((s, a) => s + Number(a.amount || 0), 0) * 100) / 100;
      updatedPayments.push({
        ...pay,
        allocatedAmount: nextAlloc,
        allocations: remaining,
        updatedAt: ts,
      });
    });
    return { updatedPayments, deletedPaymentIds };
  }

  /**
   * Allocate a standalone payment oldest-first (FIFO) across a party's unpaid/partial
   * Bills (for customers) or Purchases (for suppliers).
   * Returns { updatedDocs, allocatedAmount, allocations }.
   */
  function allocatePaymentToDocs(party, partyType, payment, appState) {
    const isSup = partyType === "supplier";
    const col = isSup ? "purchases" : "bills";
    const idField = isSup ? "supplierId" : "customerId";
    const nameField = isSup ? "supplierName" : "customerName";
    const phoneField = isSup ? "supplierPhone" : "customerPhone";
    const noField = isSup ? "purchaseNo" : "billNo";
    const phoneDigits = (p) => {
      const d = String(p || "").replace(/\D/g, "");
      return d.length >= 10 ? d.slice(-10) : "";
    };
    const pId = party && party.id ? String(party.id) : "";
    const pPhone = phoneDigits(party && party.phone);
    const pName = String((party && party.name) || "").trim().toLowerCase();

    const unpaid = ((appState && appState[col]) || [])
      .filter((doc) => {
        if (!doc || doc.status === "Cancelled" || Number(doc.balanceDue || 0) <= 0) return false;
        if (doc[idField]) return Boolean(pId && String(doc[idField]) === pId);
        const dPhone = phoneDigits(doc[phoneField]);
        if (pPhone && dPhone && pPhone === dPhone) return true;
        if (!dPhone && pName && String(doc[nameField] || "").trim().toLowerCase() === pName) return true;
        return false;
      })
      .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || parseTs(a.updatedAt) - parseTs(b.updatedAt));

    let rem = Math.max(0, Number((payment && payment.amount) || 0));
    const updatedDocs = [];
    const allocations = [];
    let allocatedAmount = 0;

    for (const doc of unpaid) {
      if (rem <= 0) break;
      const due = Math.max(0, Number(doc.balanceDue || 0));
      const take = Math.min(rem, due);
      if (take <= 0) continue;
      rem = Math.round((rem - take) * 100) / 100;
      allocatedAmount = Math.round((allocatedAmount + take) * 100) / 100;

      const prevCash = doc.cashPaid !== undefined ? Number(doc.cashPaid || 0) : (doc.paymentMethod === "Cash" ? Number(doc.paidAmount || 0) : 0);
      const prevUpi = doc.upiPaid !== undefined ? Number(doc.upiPaid || 0) : (doc.paymentMethod === "UPI" ? Number(doc.paidAmount || 0) : 0);
      const nextCash = payment.method === "Cash" ? Math.round((prevCash + take) * 100) / 100 : prevCash;
      const nextUpi = payment.method === "UPI" ? Math.round((prevUpi + take) * 100) / 100 : prevUpi;
      const nextPaid = Math.round((Number(doc.paidAmount || 0) + take) * 100) / 100;
      const nextDue = Math.max(0, Math.round((Number(doc.total || 0) - nextPaid) * 100) / 100);
      const nextMethod = nextCash > 0 && nextUpi > 0 ? "Split" : nextUpi > 0 ? "UPI" : nextCash > 0 ? "Cash" : (payment.method || "Cash");
      const nextFifo = Math.round((Number(doc.allocatedFromPayments || 0) + take) * 100) / 100;
      const nextFifoCash = payment.method === "Cash" ? Math.round((Number(doc.fifoCash || 0) + take) * 100) / 100 : Number(doc.fifoCash || 0);
      const nextFifoUpi = payment.method === "UPI" ? Math.round((Number(doc.fifoUpi || 0) + take) * 100) / 100 : Number(doc.fifoUpi || 0);

      updatedDocs.push({
        ...doc,
        paidAmount: nextPaid,
        cashPaid: nextCash,
        upiPaid: nextUpi,
        allocatedFromPayments: nextFifo,
        fifoCash: nextFifoCash,
        fifoUpi: nextFifoUpi,
        balanceDue: nextDue,
        paymentMethod: nextMethod,
      });
      allocations.push({ docId: doc.id, docNo: doc[noField] || doc.id, amount: take, method: payment.method || "Cash" });
    }

    return { col, updatedDocs, allocatedAmount, allocations };
  }

  /**
   * Reverse all previous FIFO allocations of a payment before editing or deleting it.
   * Eliminates double-counting on Edit Payment AND ghost Paid bills on Delete Payment!
   */
  function reversePaymentFromDocs(payment, appState) {
    const isSup = payment && payment.partyType === "supplier";
    const col = isSup ? "purchases" : "bills";
    const allocs = Array.isArray(payment && payment.allocations) ? payment.allocations : [];
    if (!allocs.length) return { col, updatedDocs: [] };
    const docs = ((appState && appState[col]) || []);
    const updatedDocs = [];
    allocs.forEach((a) => {
      if (!a || !a.docId || Number(a.amount || 0) <= 0) return;
      const doc = docs.find((d) => d && d.id === a.docId);
      if (!doc) return;
      const take = Number(a.amount || 0);
      const meth = a.method || payment.method || "Cash";
      const prevCash = doc.cashPaid !== undefined ? Number(doc.cashPaid || 0) : (doc.paymentMethod === "Cash" ? Number(doc.paidAmount || 0) : 0);
      const prevUpi = doc.upiPaid !== undefined ? Number(doc.upiPaid || 0) : (doc.paymentMethod === "UPI" ? Number(doc.paidAmount || 0) : 0);
      const nextCash = meth === "Cash" ? Math.max(0, Math.round((prevCash - take) * 100) / 100) : prevCash;
      const nextUpi = meth === "UPI" ? Math.max(0, Math.round((prevUpi - take) * 100) / 100) : prevUpi;
      const nextPaid = Math.max(0, Math.round((Number(doc.paidAmount || 0) - take) * 100) / 100);
      const nextDue = Math.max(0, Math.round((Number(doc.total || 0) - nextPaid) * 100) / 100);
      const nextFifo = Math.max(0, Math.round((Number(doc.allocatedFromPayments || 0) - take) * 100) / 100);
      const nextFifoCash = meth === "Cash" ? Math.max(0, Math.round((Number(doc.fifoCash || 0) - take) * 100) / 100) : Number(doc.fifoCash || 0);
      const nextFifoUpi = meth === "UPI" ? Math.max(0, Math.round((Number(doc.fifoUpi || 0) - take) * 100) / 100) : Number(doc.fifoUpi || 0);
      const nextMethod = nextCash > 0 && nextUpi > 0 ? "Split" : nextUpi > 0 ? "UPI" : nextCash > 0 ? "Cash" : (nextPaid > 0 ? (doc.paymentMethod && doc.paymentMethod !== "Cash" && doc.paymentMethod !== "UPI" ? doc.paymentMethod : "Bank") : "Unpaid");

      updatedDocs.push({
        ...doc,
        paidAmount: nextPaid,
        cashPaid: nextCash,
        upiPaid: nextUpi,
        allocatedFromPayments: nextFifo,
        fifoCash: nextFifoCash,
        fifoUpi: nextFifoUpi,
        balanceDue: nextDue,
        paymentMethod: nextMethod,
      });
    });
    return { col, updatedDocs };
  }

  /**
   * Look up the last rate sold to a repeat customer/electrician/contractor for an item.
   */
  function getLastSoldPrice(customerId, customerPhone, itemId, bills) {
    if (!itemId || (!customerId && !customerPhone)) return null;
    const phoneDigits = (p) => {
      const d = String(p || "").replace(/\D/g, "");
      return d.length >= 10 ? d.slice(-10) : "";
    };
    const pPhone = phoneDigits(customerPhone);
    const sorted = (Array.isArray(bills) ? bills : [])
      .filter((b) => b && b.status !== "Cancelled")
      .slice()
      .sort((a, b) => parseTs(b.date || b.updatedAt) - parseTs(a.date || a.updatedAt));

    for (const b of sorted) {
      const idMatch = customerId && b.customerId && String(b.customerId) === String(customerId);
      const phMatch = pPhone && phoneDigits(b.customerPhone) === pPhone;
      if (!idMatch && !phMatch) continue;
      const line = (b.items || []).find((l) => l && l.itemId === itemId && Number(l.price || 0) > 0);
      if (line) {
        return { price: Number(line.price), date: String(b.date || ""), billNo: String(b.billNo || "") };
      }
    }
    return null;
  }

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
    // Critical Fix: preserve & deduplicate 30-day Recycle Bin across merges!
    const binMap = new Map();
    [...(loc.recycleBin || []), ...(rem.recycleBin || [])].forEach((e) => {
      if (e && e.id) binMap.set(String(e.id), e);
    });
    out.recycleBin = purgeExpiredBin(Array.from(binMap.values()));
    out.lastSyncAt = nowIso();
    return out;
  }

  async function sha256Hex(text) {
    const buf = new TextEncoder().encode(String(text || ""));
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function escapeCsvCell(value) {
    let s = value === undefined || value === null ? "" : String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function rowsToCsv(headers, rows) {
    const lines = [headers.map(escapeCsvCell).join(",")];
    rows.forEach((row) => lines.push(headers.map((h) => escapeCsvCell(row[h])).join(",")));
    return "\uFEFF" + lines.join("\r\n");
  }

  const pureApi = {
    parseTs,
    localDateStr,
    buildItemsSummary,
    computeWarrantyUntil,
    normalizeItemRecord,
    mergeTombstones,
    mergeRecords,
    mergeAuditLog,
    filterDelta,
    mergeSettings,
    mergeStates,
    computeStockDeltas,
    computePurchaseStockDeltas,
    applyStockDeltas,
    rankLowStockItems,
    numberToIndianWords,
    computePartyLedger,
    getLastSoldPrice,
    sortSearchAlpha,
    computeFinancialSummary,
    allocatePaymentToDocs,
    reversePaymentFromDocs,
    cleanupPaymentsForDoc,
    computeTaxSplit,
    computeUsageStats,
    purgeExpiredBin,
    normalizePhotos,
    normalizeState,
    createEmptyState,
    rowsToCsv,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = pureApi;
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
    storageNote: "",
    lastSyncAt: state.lastSyncAt,
    syncing: false,
    userEmail: "",
    authReady: false,
  };
  let needsGsPinHandler = null;
  let authChangeHandler = null;
  let syncInFlight = null;
  let pendingSyncAfterFlight = false;
  let syncDebounceTimer = null;
  let storageWarningShown = false;
  let sheetsPinRejected = false;

  const IDB_NAME = "popy_electricals_idb";
  const IDB_STORE = "kv";
  const IDB_KEY = "state_v1";
  const DELTA_OVERLAP_MS = 120000; // 2 min safety overlap for clock skew
  const AUTO_REFRESH_MIN_GAP_MS = 20000; // skip redundant tab-switch pulls < 20s
  let lastRefreshDoneMs = 0;

  function idbOpen() {
    return new Promise((resolve) => {
      try {
        if (typeof indexedDB === "undefined") return resolve(null);
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  }

  function idbSave(next) {
    idbOpen().then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(next, IDB_KEY);
      } catch (e) {}
    });
  }

  function idbLoad() {
    return idbOpen().then((db) => {
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, "readonly");
          const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch (e) {
          resolve(null);
        }
      });
    });
  }

  function loadLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyState(cfg);
      const parsed = normalizeState(JSON.parse(raw), cfg);
      parsed.items = parsed.items.map(normalizeItemRecord);
      return parsed;
    } catch (e) {
      return createEmptyState(cfg);
    }
  }

  // Hydrate larger offline cache from IndexedDB on startup (never overwrites newer local state)
  if (typeof window !== "undefined") {
    idbLoad().then((idbState) => {
      if (!idbState || typeof idbState !== "object") return;
      const norm = normalizeState(idbState, cfg);
      norm.items = norm.items.map(normalizeItemRecord);
      const merged = mergeStates(state, norm, cfg);
      if (merged.lastFirestoreSyncAt || norm.lastFirestoreSyncAt) {
        merged.lastFirestoreSyncAt = parseTs(state.lastFirestoreSyncAt) >= parseTs(norm.lastFirestoreSyncAt)
          ? state.lastFirestoreSyncAt : norm.lastFirestoreSyncAt;
      }
      if (merged.lastSheetsSyncAt || norm.lastSheetsSyncAt) {
        merged.lastSheetsSyncAt = parseTs(state.lastSheetsSyncAt) >= parseTs(norm.lastSheetsSyncAt)
          ? state.lastSheetsSyncAt : norm.lastSheetsSyncAt;
      }
      state = merged;
      notify();
    });
  }

  function saveLocal(nextState, skipNotify) {
    state = normalizeState(nextState, cfg);
    // Primary durable offline store: IndexedDB (hundreds of MB+ capacity)
    idbSave(state);
    // Fast boot mirror: LocalStorage (5 MB cap; graceful fallback to IndexedDB when full)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      storageWarningShown = false;
      syncStatus.storageNote = "";
    } catch (e) {
      if (!storageWarningShown) {
        storageWarningShown = true;
        syncStatus.storageNote = "Using IndexedDB offline cache (5 MB LocalStorage full — safe, no data lost).";
      }
    }
    if (!skipNotify) notify();
  }

  function notify() {
    listeners.forEach((fn) => {
      try {
        fn(state, { ...syncStatus });
      } catch (e) {}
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
      const next = String(pin || "").trim();
      const prev = localStorage.getItem(GS_PIN_KEY) || "";
      if (next) localStorage.setItem(GS_PIN_KEY, next);
      else localStorage.removeItem(GS_PIN_KEY);
      if (next !== prev) sheetsPinRejected = false;
    } catch (e) {}
  }

  function getEffectivePinHash() {
    try {
      const localHash = String(localStorage.getItem(LOCAL_PIN_HASH_KEY) || "").trim().toLowerCase();
      if (localHash) return localHash;
    } catch (e) {}
    return cfg.auth && cfg.auth.pinHash ? String(cfg.auth.pinHash).trim().toLowerCase() : "";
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

  async function changeLocalDevicePin(currentPin, newPin) {
    const expected = getEffectivePinHash();
    if (expected) {
      const check = await verifyDevicePin(currentPin);
      if (!check.ok) return { ok: false, error: "Current PIN is incorrect." };
    }
    if (!newPin || String(newPin).trim().length < 4) {
      return { ok: false, error: "New PIN must be at least 4 characters." };
    }
    await setLocalDevicePin(newPin);
    return { ok: true };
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
    const lockedUntil = attempts >= maxAttempts ? Date.now() + lockoutSeconds * 1000 : 0;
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
      syncStatus.authReady = true;
      syncStatus.firebaseError = "Firebase SDK or config missing";
      if (authChangeHandler) authChangeHandler(null);
      return false;
    }
    try {
      firebaseApp = window.firebase.apps.length
        ? window.firebase.app()
        : window.firebase.initializeApp(cfg.firebase);
      fbAuth = window.firebase.auth();
      fbDb = window.firebase.firestore();
      fbDb.enablePersistence({ synchronizeTabs: true }).catch(() => {});

      // 3-second fail-safe watchdog so "Checking secure session…" never hangs on slow/offline networks
      let authResolved = false;
      const authWatchdog = setTimeout(() => {
        if (authResolved) return;
        syncStatus.authReady = true;
        if (fbAuth && fbAuth.currentUser) {
          syncStatus.userEmail = fbAuth.currentUser.email || "";
        }
        notify();
        if (authChangeHandler) authChangeHandler(fbAuth ? fbAuth.currentUser : null);
      }, 3000);

      fbAuth.onAuthStateChanged((user) => {
        authResolved = true;
        clearTimeout(authWatchdog);
        syncStatus.authReady = true;
        syncStatus.userEmail = user ? user.email || "" : "";
        if (user) attachFirestoreListeners();
        else {
          detachFirestoreListeners();
          syncStatus.firebaseConnected = false;
        }
        notify();
        if (authChangeHandler) authChangeHandler(user);
      });
      return true;
    } catch (e) {
      syncStatus.authReady = true;
      syncStatus.firebaseError = String(e.message || e);
      if (authChangeHandler) authChangeHandler(null);
      return false;
    }
  }

  async function signInEmailPassword(email, password) {
    if (!initFirebase()) throw new Error("Firebase is not initialized.");
    const cleanEmail = String(email || "").trim().toLowerCase();
    const res = await fbAuth.signInWithEmailAndPassword(cleanEmail, String(password || ""));
    if (cleanEmail !== "popyelectricals@gmail.com" && fbDb) {
      try {
        const doc = await fbDb.collection("allowedUsers").doc(cleanEmail).get({ source: "server" });
        if (!doc.exists || !doc.data() || doc.data().active !== true) {
          await fbAuth.signOut();
          throw new Error("This account has been blocked or is not authorized by the owner.");
        }
      } catch (err) {
        if (err && /blocked|authorized/i.test(String(err.message || ""))) throw err;
        // If offline or rules unreachable, allow cached sign-in to proceed safely
      }
    }
    return res.user;
  }

  async function sendPasswordReset(email) {
    if (!initFirebase()) return { ok: false, error: "Firebase not ready." };
    const clean = String(email || "").trim().toLowerCase();
    if (!clean) return { ok: false, error: "Enter email address first." };
    try {
      await fbAuth.sendPasswordResetEmail(clean);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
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
      } catch (e) {}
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
            if (d._deleted) remoteDel[doc.id] = { deletedAt: d.deletedAt || d.updatedAt || "1970-01-01T00:00:01.000Z" };
            else remoteRecs.push({ ...d, id: doc.id });
          });
          const normalizedRemote = col === "items" ? remoteRecs.map(normalizeItemRecord) : remoteRecs;
          const merged = mergeRecords(state[col], normalizedRemote, state.deletedIds[col], remoteDel);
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
          syncStatus.firebaseError =
            err && err.code === "permission-denied"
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
          saveLocal({
            ...state,
            settings: mergeSettings(state.settings, d.settings || d),
            auditLog: mergeAuditLog(state.auditLog, d.auditLog || []),
            lastSyncAt: nowIso(),
          });
        },
        (err) => {
          syncStatus.firebaseError = String(err && err.message ? err.message : err);
          notify();
        }
      );
    unsubs.push(unsubCfg);

    // Zero-typing TEAM_PIN vault: auto-load TEAM_PIN from private Firestore config/secrets
    const unsubSecrets = fbDb
      .collection("config")
      .doc("secrets")
      .onSnapshot(
        (doc) => {
          if (!doc.exists) return;
          const d = doc.data() || {};
          if (d.sheetsTeamPin) {
            setGsPin(d.sheetsTeamPin);
            syncStatus.sheetsError = "";
            notify();
          }
        },
        () => {
          // Non-fatal if secrets doc doesn't exist yet
        }
      );
    unsubs.push(unsubSecrets);
  }

  async function saveTeamPinToVault(pin) {
    const clean = String(pin || "").trim();
    if (!clean) return { ok: false, error: "Enter TEAM_PIN." };
    setGsPin(clean);
    if (!fbDb || !fbAuth || !fbAuth.currentUser || !isAdminUser()) {
      return { ok: true, localOnly: true };
    }
    try {
      await fbDb.collection("config").doc("secrets").set(
        { sheetsTeamPin: clean, updatedAt: nowIso() },
        { merge: true }
      );
      return { ok: true, vault: true };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  async function pushRecordToFirestore(col, record) {
    if (!fbDb || !fbAuth || !fbAuth.currentUser || !record || !record.id) return false;
    try {
      await fbDb.collection(col).doc(String(record.id)).set({ ...record, _deleted: false }, { merge: true });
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
    if (!fbDb || !fbAuth || !fbAuth.currentUser || !isAdminUser()) return false;
    try {
      await fbDb
        .collection("config")
        .doc("app")
        .set({ settings: state.settings, auditLog: state.auditLog.slice(0, 200), updatedAt: nowIso() }, { merge: true });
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
      Object.keys(del).forEach((id) => ops.push(pushTombstoneToFirestore(col, id, del[id].deletedAt)));
    });
    ops.push(pushConfigToFirestore());
    await Promise.allSettled(ops);
    return true;
  }

  function scheduleSheetsSync() {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
      syncWithSheets({ silentIfNoPin: true });
    }, 1500);
  }

  async function syncWithSheets(options) {
    const opts = options || {};
    const url = getSheetsUrl();
    if (!url) {
      syncStatus.sheetsConnected = false;
      syncStatus.sheetsError = "";
      notify();
      return { ok: false, skipped: true };
    }
    if (!navigator.onLine) {
      syncStatus.online = false;
      notify();
      return { ok: false, skipped: true };
    }
    const pin = getGsPin();
    if (!pin) {
      syncStatus.sheetsConnected = false;
      syncStatus.sheetsError = "TEAM_PIN needed (tap status pill or Settings)";
      notify();
      if (!opts.silentIfNoPin && needsGsPinHandler) needsGsPinHandler();
      return { ok: false, needsPin: true, error: syncStatus.sheetsError };
    }
    if (sheetsPinRejected && !opts.force) {
      return { ok: false, skipped: true, pinRejected: true, error: syncStatus.sheetsError };
    }
    if (opts.force) sheetsPinRejected = false;
    if (syncInFlight) {
      pendingSyncAfterFlight = true;
      return syncInFlight;
    }

    syncStatus.syncing = true;
    notify();

    syncInFlight = (async () => {
      try {
        const useDelta = Boolean(!opts.force && state.lastSheetsSyncAt);
        const sinceMs = useDelta ? Math.max(0, parseTs(state.lastSheetsSyncAt) - DELTA_OVERLAP_MS) : 0;
        const sinceIso = useDelta && sinceMs > 0 ? new Date(sinceMs).toISOString() : "";
        const pick = (col, mapFn) => {
          const d = useDelta ? filterDelta(state[col], state.deletedIds[col], sinceMs) : { records: state[col], deletedIds: state.deletedIds[col] };
          return { records: mapFn ? d.records.map(mapFn) : d.records, deletedIds: d.deletedIds };
        };
        const dBills = pick("bills", (b) => ({ ...b, itemsSummary: b.itemsSummary || buildItemsSummary(b.items) }));
        const dEsts = pick("estimates", (e) => ({ ...e, itemsSummary: e.itemsSummary || buildItemsSummary(e.items) }));
        const dPurs = pick("purchases", (p) => ({ ...p, itemsSummary: p.itemsSummary || buildItemsSummary(p.items) }));
        const dItems = pick("items");
        const dExps = pick("expenses");
        const dSup = pick("suppliers");
        const dCus = pick("customers");
        const dPay = pick("payments");

        const resp = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: useDelta ? "syncDelta" : "syncAll",
            since: sinceIso,
            pin,
            bills: dBills.records,
            estimates: dEsts.records,
            purchases: dPurs.records,
            items: dItems.records,
            expenses: dExps.records,
            suppliers: dSup.records,
            customers: dCus.records,
            payments: dPay.records,
            auditLog: useDelta ? state.auditLog.slice(0, 40) : state.auditLog.slice(0, 200),
            deletedIds: {
              bills: dBills.deletedIds,
              estimates: dEsts.deletedIds,
              purchases: dPurs.deletedIds,
              items: dItems.deletedIds,
              expenses: dExps.deletedIds,
              suppliers: dSup.deletedIds,
              customers: dCus.deletedIds,
              payments: dPay.deletedIds,
            },
            settings: state.settings,
          }),
        });
        const data = await resp.json();
        if (!data || !data.ok) {
          syncStatus.sheetsConnected = false;
          syncStatus.sheetsError = (data && data.error) || "Sheets sync failed";
          const isLockBusy = Boolean(data && data.busy) || /lock timeout|sheet is busy/i.test(syncStatus.sheetsError);
          if ((data && data.locked) || /invalid\s+team_pin|team_pin\s+is\s+not\s+configured/i.test(syncStatus.sheetsError)) {
            sheetsPinRejected = true;
          }
          if (isLockBusy && !opts._retriedLock) {
            setTimeout(() => {
              syncWithSheets({ ...opts, _retriedLock: true, silentIfNoPin: true });
            }, 3500);
          }
          return { ok: false, error: syncStatus.sheetsError, busy: isLockBusy, locked: Boolean(data && data.locked) };
        }
        sheetsPinRejected = false;

        const remoteState = {
          bills: (data.bills && data.bills.records) || [],
          estimates: (data.estimates && data.estimates.records) || [],
          purchases: (data.purchases && data.purchases.records) || [],
          items: ((data.items && data.items.records) || []).map(normalizeItemRecord),
          expenses: (data.expenses && data.expenses.records) || [],
          suppliers: (data.suppliers && data.suppliers.records) || [],
          customers: (data.customers && data.customers.records) || [],
          payments: (data.payments && data.payments.records) || [],
          auditLog: (data.auditLog && data.auditLog.records) || [],
          deletedIds: {
            bills: (data.bills && data.bills.deletedIds) || {},
            estimates: (data.estimates && data.estimates.deletedIds) || {},
            purchases: (data.purchases && data.purchases.deletedIds) || {},
            items: (data.items && data.items.deletedIds) || {},
            expenses: (data.expenses && data.expenses.deletedIds) || {},
            suppliers: (data.suppliers && data.suppliers.deletedIds) || {},
            customers: (data.customers && data.customers.deletedIds) || {},
            payments: (data.payments && data.payments.deletedIds) || {},
          },
          settings: data.settings || null,
        };
        const merged = mergeStates(state, remoteState, cfg);
        merged.lastSheetsSyncAt = (data && data.serverTime) || nowIso();
        // Bidirectional Sheets -> Firestore: push any new/newer Sheet-originated records up to Firestore!
        if (fbDb && fbAuth && fbAuth.currentUser) {
          COLLECTIONS.forEach((col) => {
            const localById = new Map((state[col] || []).map((r) => [String(r.id), r]));
            (remoteState[col] || []).forEach((rr) => {
              if (!rr || !rr.id) return;
              const lr = localById.get(String(rr.id));
              const rTs = parseTs(rr.updatedAt);
              const lTs = lr ? parseTs(lr.updatedAt) : -1;
              if (!lr || rTs > lTs) {
                pushRecordToFirestore(col, rr);
              }
            });
          });
        }
        syncStatus.sheetsConnected = true;
        syncStatus.sheetsError = "";
        syncStatus.lastSyncAt = merged.lastSyncAt;
        // Always notify so edits/cancellations/payments from other devices refresh Total Income immediately!
        saveLocal(merged, false);
        return { ok: true };
      } catch (e) {
        syncStatus.sheetsConnected = false;
        syncStatus.sheetsError = String(e.message || e);
        return { ok: false, error: syncStatus.sheetsError };
      } finally {
        syncStatus.syncing = false;
        syncInFlight = null;
        notify();
        if (pendingSyncAfterFlight) {
          pendingSyncAfterFlight = false;
          scheduleSheetsSync();
        }
      }
    })();

    return syncInFlight;
  }

  /**
   * Compress camera/gallery image client-side to ~80-150KB JPEG before Drive upload.
   */
  async function compressImageToBase64(file, maxWidth = 1024, quality = 0.72) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not read image."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Invalid image file."));
        img.onload = () => {
          const scale = Math.min(1, maxWidth / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", quality);
          const base64 = dataUrl.split(",")[1] || "";
          resolve({ base64, dataUrl, mimeType: "image/jpeg" });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function uploadPhoto(file, folder, fileName) {
    const url = getSheetsUrl();
    const pin = getGsPin();
    if (!url || !pin) {
      return { ok: false, error: "Set Google Sheets Web App URL & TEAM_PIN in Settings first." };
    }
    try {
      const compressed = await compressImageToBase64(file);
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "uploadPhoto",
          pin,
          folder: folder || "Items",
          fileName: fileName || `popy-${Date.now()}.jpg`,
          mimeType: compressed.mimeType,
          dataBase64: compressed.base64,
        }),
      });
      const data = await resp.json();
      if (!data || !data.ok) return { ok: false, error: (data && data.error) || "Photo upload failed" };
      return data;
    } catch (e) {
      return { ok: false, error: "Photo upload failed: " + String((e && e.message) || e) };
    }
  }

  async function refreshAll(opts) {
    const o = opts || {};
    syncStatus.online = navigator.onLine;
    if (!navigator.onLine) {
      notify();
      return { ok: false, offline: true };
    }
    const nowMs = Date.now();
    if (!o.force && lastRefreshDoneMs && nowMs - lastRefreshDoneMs < AUTO_REFRESH_MIN_GAP_MS) {
      return { ok: true, throttled: true };
    }
    if (fbDb && fbAuth && fbAuth.currentUser) {
      try {
        const useDelta = Boolean(!o.force && state.lastFirestoreSyncAt);
        const sinceMs = useDelta ? Math.max(0, parseTs(state.lastFirestoreSyncAt) - DELTA_OVERLAP_MS) : 0;
        const sinceIso = useDelta && sinceMs > 0 ? new Date(sinceMs).toISOString() : "";
        const remote = createEmptyState(cfg);
        await Promise.all(
          COLLECTIONS.map(async (col) => {
            const ref = useDelta
              ? fbDb.collection(col).where("updatedAt", ">=", sinceIso)
              : fbDb.collection(col);
            const snap = await ref.get({ source: "server" });
            snap.forEach((doc) => {
              const d = doc.data() || {};
              if (d._deleted) remote.deletedIds[col][doc.id] = { deletedAt: d.deletedAt || d.updatedAt || "1970-01-01T00:00:01.000Z" };
              else remote[col].push(col === "items" ? normalizeItemRecord({ ...d, id: doc.id }) : { ...d, id: doc.id });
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
        merged.lastFirestoreSyncAt = nowIso();
        syncStatus.firebaseConnected = true;
        syncStatus.firebaseError = "";
        syncStatus.lastSyncAt = merged.lastSyncAt;
        saveLocal(merged);
      } catch (e) {
        syncStatus.firebaseError = String(e.message || e);
      }
    }
    const res = await syncWithSheets(o);
    lastRefreshDoneMs = Date.now();
    return res;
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
    return [entry, ...state.auditLog].slice(0, 500);
  }

  function upsertRecord(col, record, auditSummary, extraItemUpdates) {
    const ts = nowIso();
    const withSummary =
      col === "bills" || col === "estimates" || col === "purchases"
        ? { ...record, itemsSummary: buildItemsSummary(record.items), updatedAt: ts }
        : { ...record, updatedAt: ts };
    const existingIdx = state[col].findIndex((r) => r.id === withSummary.id);
    const list = state[col].slice();
    if (existingIdx >= 0) list[existingIdx] = withSummary;
    else list.unshift(withSummary);

    const nextDel = { ...state.deletedIds[col] };
    delete nextDel[withSummary.id];
    const nextItems = extraItemUpdates && extraItemUpdates.items ? extraItemUpdates.items : state.items;
    const changedItems = extraItemUpdates && extraItemUpdates.changedItems ? extraItemUpdates.changedItems : [];

    saveLocal({
      ...state,
      [col]: list,
      items: col === "items" ? list : nextItems,
      deletedIds: { ...state.deletedIds, [col]: nextDel },
      auditLog: auditSummary
        ? addAuditEntry(existingIdx >= 0 ? "UPDATE" : "CREATE", col, withSummary.id, auditSummary)
        : state.auditLog,
    });

    pushRecordToFirestore(col, withSummary);
    changedItems.forEach((it) => pushRecordToFirestore("items", it));
    pushConfigToFirestore();
    scheduleSheetsSync();
    return withSummary;
  }

  /**
   * Batch upsert multiple records with ONE single Google Sheets sync call.
   */
  function batchUpsertRecords(col, records, auditSummary) {
    const ts = nowIso();
    const list = state[col].slice();
    const nextDel = { ...state.deletedIds[col] };
    const stamped = (Array.isArray(records) ? records : []).map((r) => ({ ...r, updatedAt: ts }));
    stamped.forEach((rec) => {
      const idx = list.findIndex((x) => x.id === rec.id);
      if (idx >= 0) list[idx] = rec;
      else list.unshift(rec);
      delete nextDel[rec.id];
    });
    saveLocal({
      ...state,
      [col]: list,
      deletedIds: { ...state.deletedIds, [col]: nextDel },
      auditLog: auditSummary ? addAuditEntry("BATCH", col, "bulk", auditSummary) : state.auditLog,
    });
    stamped.forEach((rec) => pushRecordToFirestore(col, rec));
    pushConfigToFirestore();
    syncWithSheets({ silentIfNoPin: true });
    return stamped;
  }

  function deleteRecord(col, id, auditSummary, extraItemUpdates) {
    const ts = nowIso();
    const doomed = state[col].find((r) => r.id === id);
    const nextDel = { ...state.deletedIds[col], [id]: { deletedAt: ts } };
    const nextList = state[col].filter((r) => r.id !== id);
    const nextItems = extraItemUpdates && extraItemUpdates.items ? extraItemUpdates.items : state.items;
    const changedItems = extraItemUpdates && extraItemUpdates.changedItems ? extraItemUpdates.changedItems : [];
    const nextBin = purgeExpiredBin(state.recycleBin);
    if (doomed) {
      nextBin.unshift({
        id: "bin-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 5),
        col,
        label: doomed.billNo || doomed.estimateNo || doomed.purchaseNo || doomed.name || doomed.title || id,
        data: doomed,
        deletedAt: ts,
      });
    }

    saveLocal({
      ...state,
      [col]: nextList,
      items: col === "items" ? nextList : nextItems,
      recycleBin: nextBin,
      deletedIds: { ...state.deletedIds, [col]: nextDel },
      auditLog: auditSummary ? addAuditEntry("DELETE", col, id, auditSummary) : state.auditLog,
    });
    pushTombstoneToFirestore(col, id, ts);
    changedItems.forEach((it) => pushRecordToFirestore("items", it));
    pushConfigToFirestore();
    scheduleSheetsSync();
  }

  function restoreFromBin(binId) {
    const entry = (state.recycleBin || []).find((x) => x.id === binId);
    if (!entry || !entry.col || !entry.data) return { ok: false, error: "Entry not found." };
    const ts = nowIso();
    const restored = { ...entry.data, updatedAt: ts };
    const nextBin = (state.recycleBin || []).filter((x) => x.id !== binId);
    const col = entry.col;
    const alreadyActive = (state[col] || []).some((r) => r.id === restored.id);
    const list = (state[col] || []).filter((r) => r.id !== restored.id);
    list.unshift(restored);
    const nextDel = { ...state.deletedIds[col] };
    delete nextDel[restored.id];

    // Critical Fix #5: re-apply stock impact ONLY if not already active (prevents double-adjust!)
    let nextItems = state.items;
    let changedItems = [];
    if (!alreadyActive && col === "bills" && restored.status !== "Cancelled") {
      const stockRes = applyStockDeltas(state.items, computeStockDeltas(null, restored), ts);
      nextItems = stockRes.items;
      changedItems = stockRes.changedItems;
    } else if (!alreadyActive && col === "purchases" && restored.status !== "Cancelled") {
      const stockRes = applyStockDeltas(state.items, computePurchaseStockDeltas(null, restored), ts);
      nextItems = stockRes.items;
      changedItems = stockRes.changedItems;
    }

    saveLocal({
      ...state,
      [col]: list,
      items: col === "items" ? list : nextItems,
      recycleBin: nextBin,
      deletedIds: { ...state.deletedIds, [col]: nextDel },
      auditLog: addAuditEntry("RESTORE", col, restored.id, `Restored ${entry.label} from Recycle Bin${changedItems.length ? " (stock updated)" : ""}`),
    });
    pushRecordToFirestore(col, restored);
    changedItems.forEach((it) => pushRecordToFirestore("items", it));
    pushConfigToFirestore();
    scheduleSheetsSync();
    return { ok: true, entry };
  }

  function purgeBinItem(binId) {
    saveLocal({
      ...state,
      recycleBin: (state.recycleBin || []).filter((x) => x.id !== binId),
    });
  }

  function updateSettings(partialSettings) {
    const nextSettings = { ...state.settings, ...partialSettings, updatedAt: nowIso() };
    saveLocal({
      ...state,
      settings: nextSettings,
      auditLog: addAuditEntry("SETTINGS", "settings", "app", "Updated app settings"),
    });
    pushConfigToFirestore();
    syncWithSheets({ silentIfNoPin: true });
    return nextSettings;
  }

  async function restoreFromJson(parsed) {
    const ts = nowIso();
    const incoming = createEmptyState(cfg);
    COLLECTIONS.forEach((col) => {
      if (Array.isArray(parsed[col])) {
        incoming[col] = parsed[col].filter((r) => r && r.id).map((r) => ({ ...r, updatedAt: r.updatedAt || ts }));
      }
    });
    if (parsed.settings && typeof parsed.settings === "object") {
      incoming.settings = { ...parsed.settings, updatedAt: parsed.settings.updatedAt || ts };
    }
    if (Array.isArray(parsed.auditLog)) incoming.auditLog = parsed.auditLog;
    const merged = mergeStates(state, incoming, cfg);
    merged.auditLog = addAuditEntry("RESTORE", "backup", "json", "Merged JSON backup restore");
    saveLocal(merged);
    await pushAllToFirestore();
    await syncWithSheets({ silentIfNoPin: false });
    return merged;
  }

  function isAdminUser() {
    return String(syncStatus.userEmail || "").toLowerCase() === "popyelectricals@gmail.com";
  }

  async function listAllowedUsers() {
    if (!fbDb || !fbAuth || !fbAuth.currentUser) return [];
    const snap = await fbDb.collection("allowedUsers").get({ source: "server" });
    const out = [];
    snap.forEach((doc) => out.push({ email: doc.id, ...(doc.data() || {}) }));
    return out.sort((a, b) => String(a.email).localeCompare(String(b.email)));
  }

  async function addStaffUser(email, password, name) {
    if (!fbDb || !window.firebase) return { ok: false, error: "Firebase not ready." };
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !password || String(password).length < 6) {
      return { ok: false, error: "Valid email and 6+ character password required." };
    }
    if (!isAdminUser()) return { ok: false, error: "Only owner account can add staff." };
    try {
      // Use a secondary Firebase App instance so the owner stays signed in!
      const secName = "popy-staff-creator";
      const existing = window.firebase.apps.find((a) => a.name === secName);
      const secApp = existing || window.firebase.initializeApp(cfg.firebase, secName);
      const secAuth = secApp.auth();
      if (window.firebase.auth && window.firebase.auth.Auth && window.firebase.auth.Auth.Persistence) {
        await secAuth.setPersistence(window.firebase.auth.Auth.Persistence.NONE).catch(() => {});
      }
      let existingUser = false;
      try {
        await secAuth.createUserWithEmailAndPassword(cleanEmail, String(password));
      } catch (authErr) {
        if (!authErr || authErr.code !== "auth/email-already-in-use") throw authErr;
        existingUser = true;
      } finally {
        await secAuth.signOut().catch(() => {});
      }
      await fbDb.collection("allowedUsers").doc(cleanEmail).set(
        {
          email: cleanEmail,
          name: String(name || "").trim(),
          role: "staff",
          active: true,
          updatedAt: nowIso(),
        },
        { merge: true }
      );
      return { ok: true, existingUser };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  async function setStaffActive(email, active) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!fbDb || !isAdminUser() || !cleanEmail) return { ok: false, error: "Not authorized." };
    try {
      await fbDb.collection("allowedUsers").doc(cleanEmail).set(
        { active: Boolean(active), updatedAt: nowIso() },
        { merge: true }
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  function exportJson() {
    return JSON.stringify({ app: "POPY ELECTRICALS", exportedAt: nowIso(), version: 2, ...state }, null, 2);
  }

  function exportBillsCsv() {
    return rowsToCsv(
      ["billNo", "date", "customerName", "customerPhone", "itemsSummary", "subtotal", "discountAmount", "taxEnabled", "cgst", "sgst", "total", "paidAmount", "balanceDue", "paymentMethod", "status", "photoUrl", "note"],
      state.bills
    );
  }

  function exportPurchasesCsv() {
    return rowsToCsv(
      ["purchaseNo", "supplierBillNo", "date", "supplierName", "supplierPhone", "itemsSummary", "subtotal", "discountAmount", "taxEnabled", "cgst", "sgst", "total", "paidAmount", "balanceDue", "paymentMethod", "status", "photoUrl", "note"],
      state.purchases
    );
  }

  function exportItemsCsv() {
    return rowsToCsv(["hsn", "sku", "name", "category", "unit", "mrp", "price", "stock", "lowStock", "gstRate", "warranty", "photoUrl"], state.items);
  }

  function exportExpensesCsv() {
    return rowsToCsv(["date", "category", "title", "amount", "paymentMethod", "note"], state.expenses);
  }

  function exportSuppliersCsv() {
    return rowsToCsv(["name", "phone", "gstin", "address", "category", "openingBalance", "creditLimit", "photoUrl", "note"], state.suppliers);
  }

  function exportCustomersCsv() {
    return rowsToCsv(["name", "phone", "type", "gstin", "address", "openingBalance", "creditLimit", "photoUrl", "note"], state.customers);
  }

  function exportPaymentsCsv() {
    return rowsToCsv(["date", "partyType", "partyName", "amount", "method", "reference", "photoUrl", "note"], state.payments);
  }

  window.addEventListener("online", () => {
    syncStatus.online = true;
    notify();
    refreshAll({ silentIfNoPin: true });
  });
  window.addEventListener("pagehide", () => {
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
      syncWithSheets({ silentIfNoPin: true });
    }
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
    sendPasswordReset,
    signOutUser,
    getGsPin,
    setGsPin,
    isSheetsPinRejected: () => sheetsPinRejected,
    getEffectivePinHash,
    setLocalDevicePin,
    verifyDevicePin,
    changeLocalDevicePin,
    getLockoutInfo,
    recordFailedPinAttempt,
    clearLockout,
    getSheetsUrl,
    upsertRecord,
    batchUpsertRecords,
    deleteRecord,
    restoreFromBin,
    purgeBinItem,
    updateSettings,
    refreshAll,
    syncWithSheets,
    pushAllToFirestore,
    restoreFromJson,
    uploadPhoto,
    compressImageToBase64,
    saveTeamPinToVault,
    scheduleSheetsSync,
    exportJson,
    isAdminUser,
    listAllowedUsers,
    addStaffUser,
    setStaffActive,
    exportBillsCsv,
    exportPurchasesCsv,
    exportItemsCsv,
    exportExpensesCsv,
    exportSuppliersCsv,
    exportCustomersCsv,
    exportPaymentsCsv,
    sha256Hex,
  };
})(typeof window !== "undefined" ? window : globalThis);
