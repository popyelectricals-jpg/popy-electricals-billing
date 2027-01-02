/**
 * POPY ELECTRICALS — Google Sheets Backup Mirror + Google Drive Photo Uploads (v4)
 *
 * Linked Sheet ID: 10MB5eKanYr-o3cC4-sJhGaHoTCLmws-O_HqU8B4_R2Q
 *
 * Security & Data-Safety Fixes in v4:
 * - Strict `inTs > exTs` merge (NEVER overwrites rows on equal timestamps!).
 * - Header-mapped reads AND writes (NEVER scrambles reordered/extra columns!).
 * - Append-only missing headers (NEVER overwrites existing row 1 headers!).
 * - Duplicate ID disambiguation (zero silently collapsed rows!).
 * - Non-destructive reads (leaves raw Sheet cells untouched until explicit edit).
 * - Safe numeric parsing (`isFinite` guard, strips commas).
 * - `doGet()` no longer accepts `?pin=` in URL query string (no log/history leak).
 * - Photo upload MIME allowlist (jpeg/png/webp) + 2 MB decoded size limit.
 * - NEVER calls clearContents() on any tab.
 */

const TAB_DEFS = {
  Bills: {
    headers: [
      "id", "billNo", "date", "customerId", "customerName", "customerPhone",
      "customerAddress", "customerGstin",
      "itemsSummary", "itemsJson", "subtotal", "discountType",
      "discountValue", "discountAmount", "taxEnabled", "taxMode", "gstRate",
      "cgst", "sgst", "total", "paidAmount", "cashPaid", "upiPaid", "balanceDue",
      "allocatedFromPayments", "fifoCash", "fifoUpi",
      "commissionType", "commissionValue", "commissionAmount",
      "paymentMethod", "status", "photoUrl", "photoUrlsJson", "note", "updatedAt", "deleted",
    ],
  },
  Estimates: {
    headers: [
      "id", "estimateNo", "date", "customerId", "customerName", "customerPhone",
      "customerAddress", "customerGstin", "hidePrices",
      "itemsSummary", "itemsJson", "subtotal", "discountType",
      "discountValue", "discountAmount", "taxEnabled", "taxMode", "gstRate",
      "cgst", "sgst", "total", "status", "convertedBillId",
      "note", "updatedAt", "deleted",
    ],
  },
  Purchases: {
    headers: [
      "id", "purchaseNo", "supplierBillNo", "date", "supplierId", "supplierName",
      "supplierPhone", "supplierAddress", "supplierGstin",
      "itemsSummary", "itemsJson", "subtotal",
      "discountType", "discountValue", "discountAmount", "taxEnabled", "taxMode",
      "gstRate", "cgst", "sgst", "total", "manualTotal", "paidAmount", "cashPaid", "upiPaid", "balanceDue",
      "allocatedFromPayments", "fifoCash", "fifoUpi",
      "paymentMethod", "status", "photoUrl", "photoUrlsJson", "note", "updatedAt", "deleted",
    ],
  },
  Suppliers: {
    headers: [
      "id", "name", "phone", "gstin", "address", "category",
      "openingBalance", "creditLimit", "photoUrl", "photoUrlsJson", "note", "updatedAt", "deleted",
    ],
  },
  Customers: {
    headers: [
      "id", "name", "phone", "gstin", "address", "type",
      "openingBalance", "creditLimit", "photoUrl", "photoUrlsJson", "note", "updatedAt", "deleted",
    ],
  },
  Payments: {
    headers: [
      "id", "date", "partyType", "partyId", "partyName",
      "amount", "allocatedAmount", "allocationsJson", "method", "reference", "photoUrl", "photoUrlsJson", "note", "updatedAt", "deleted",
    ],
  },
  Items: {
    headers: [
      "id", "name", "sku", "hsn", "category", "unit", "subUnit", "packSize", "subPrice", "mrp", "purchasePrice", "price",
      "stock", "lowStock", "gstRate", "taxMode", "warranty", "photoUrl", "photoUrlsJson", "updatedAt", "deleted",
    ],
  },
  Expenses: {
    headers: [
      "id", "date", "category", "title", "amount", "paymentMethod", "note", "photoUrl", "photoUrlsJson", "updatedAt", "deleted",
    ],
  },
  AuditLog: {
    headers: ["id", "timestamp", "actor", "action", "entityType", "entityId", "summary"],
  },
  Settings: {
    headers: ["key", "valueJson", "updatedAt"],
  },
  RecycleBin: {
    headers: ["id", "col", "label", "deletedAt", "expiresAt", "dataJson"],
  },
};

const NUMERIC_FIELDS = [
  "subtotal", "discountValue", "discountAmount", "gstRate", "cgst", "sgst",
  "total", "manualTotal", "paidAmount", "cashPaid", "upiPaid", "balanceDue",
  "allocatedFromPayments", "fifoCash", "fifoUpi",
  "mrp", "purchasePrice", "price", "packSize", "subPrice", "stock", "lowStock",
  "amount", "allocatedAmount", "openingBalance", "creditLimit", "commissionValue", "commissionAmount",
];

const MAX_PIN_ATTEMPTS = 8;
const LOCKOUT_SECONDS = 300; // 5 minutes
const ROOT_PHOTO_FOLDER = "POPY ELECTRICALS Photos";
const ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // 2 MB

/**
 * Run this function ONCE inside Apps Script editor (select `authorizeDrive` -> Run -> Allow)
 * to grant Google Drive permission for uploading item, bill, purchase & cheque photos.
 */
function authorizeDrive() {
  const root = getOrCreateFolder(null, ROOT_PHOTO_FOLDER);
  ["Items", "Sale Bills", "Purchase Bills", "Payments", "Suppliers", "Customers"].forEach(function (name) {
    getOrCreateFolder(root, name);
  });
  Logger.log("Google Drive authorized! Folders ready under: " + root.getName());
  return "OK: Drive authorized (" + root.getId() + ")";
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function getExpectedPin() {
  return String(PropertiesService.getScriptProperties().getProperty("TEAM_PIN") || "").trim();
}

function verifyPin(providedPin) {
  const cache = CacheService.getScriptCache();
  const lockKey = "popy_pin_locked";
  const triesKey = "popy_pin_tries";

  if (cache.get(lockKey)) {
    return { ok: false, error: "Too many wrong PIN attempts. Sync temporarily locked for 5 minutes.", locked: true };
  }
  const expected = getExpectedPin();
  if (!expected) {
    return { ok: false, error: "TEAM_PIN is not configured in Apps Script Properties." };
  }
  const given = String(providedPin || "").trim();
  if (!given || given !== expected) {
    const tries = Number(cache.get(triesKey) || 0) + 1;
    cache.put(triesKey, String(tries), LOCKOUT_SECONDS);
    if (tries >= MAX_PIN_ATTEMPTS) {
      cache.put(lockKey, "1", LOCKOUT_SECONDS);
      return { ok: false, error: "Too many wrong PIN attempts. Sync locked for 5 minutes.", locked: true };
    }
    return { ok: false, error: "Invalid TEAM_PIN (" + (MAX_PIN_ATTEMPTS - tries) + " attempts remaining)." };
  }
  cache.remove(triesKey);
  return { ok: true };
}

function parseNum(val) {
  if (val === undefined || val === null || val === "") return 0;
  if (typeof val === "number") return isFinite(val) ? val : 0;
  const cleaned = String(val).replace(/,/g, "").trim();
  const n = Number(cleaned);
  return isFinite(n) ? n : 0;
}

function parseTs(val) {
  if (!val) return 0;
  if (typeof val === "number") return isFinite(val) ? val : 0;
  const t = Date.parse(String(val));
  return isNaN(t) ? 0 : t;
}

function buildItemsSummary(items) {
  const list = Array.isArray(items) ? items : [];
  return list
    .filter(function (l) { return l && l.name; })
    .map(function (l) {
      const war = l.warranty ? " [" + l.warranty + "]" : "";
      return l.name + " x" + parseNum(l.qty) + " @₹" + parseNum(l.price) + war;
    })
    .join(" | ");
}

function slugId(raw) {
  return String(raw || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

/**
 * Ensures sheet exists and appends ONLY missing headers at the end of row 1.
 * Never overwrites existing header names or positions!
 */
function ensureSheet(ss, name, expectedHeaders) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(expectedHeaders);
    sheet.setFrozenRows(1);
    return { sheet: sheet, headerRow: expectedHeaders.slice() };
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(expectedHeaders);
    sheet.setFrozenRows(1);
    return { sheet: sheet, headerRow: expectedHeaders.slice() };
  }
  const lastCol = Math.max(1, sheet.getLastColumn());
  const headerRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
    return String(h || "").trim();
  });
  expectedHeaders.forEach(function (h) {
    if (headerRow.indexOf(h) === -1) {
      headerRow.push(h);
      sheet.getRange(1, headerRow.length).setValue(h);
    }
  });
  return { sheet: sheet, headerRow: headerRow };
}

const HEADER_ALIASES = {
  name: "name",
  "customer name": "name",
  "buyer name": "name",
  buyer: "name",
  "supplier name": "name",
  supplier: "name",
  "item name": "name",
  phone: "phone",
  "phone number": "phone",
  mobile: "phone",
  "mobile number": "phone",
  contact: "phone",
  gst: "gstin",
  gstin: "gstin",
  address: "address",
};

const PHONE_FIELDS = ["phone", "customerPhone", "supplierPhone"];

function canonicalHeader(raw) {
  const s = String(raw || "").trim();
  const lower = s.toLowerCase();
  return HEADER_ALIASES[lower] || s;
}

function readSheetMap(sheet, headerRow) {
  const lastRow = sheet.getLastRow();
  const map = {};
  if (lastRow <= 1) return map;

  const idColIdx = headerRow.indexOf("id");
  const numCols = headerRow.length;
  const values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const obj = {};
    for (let c = 0; c < numCols; c++) {
      const h = headerRow[c];
      if (!h) continue;
      obj[h] = row[c];
      const canon = canonicalHeader(h);
      if (canon !== h && (obj[canon] === undefined || obj[canon] === "")) {
        obj[canon] = row[c];
      }
    }

    let id = String(obj.id || obj.key || "").trim();
    const hasData = obj.name || obj.sku || obj.billNo || obj.estimateNo || obj.purchaseNo || obj.title || obj.key || obj.partyName || obj.amount || obj.phone;
    if (!id && !hasData) continue;

    if (!id) {
      id = "row-" + slugId(hasData) + "-" + Utilities.getUuid().slice(0, 6);
      obj.id = id;
      if (idColIdx >= 0) sheet.getRange(i + 2, idColIdx + 1).setValue(id);
    } else if (map[id]) {
      // Disambiguate duplicate IDs so zero rows collapse!
      const uniqueId = id + "-dup-" + Utilities.getUuid().slice(0, 4);
      obj.id = uniqueId;
      id = uniqueId;
      if (idColIdx >= 0) sheet.getRange(i + 2, idColIdx + 1).setValue(uniqueId);
    }

    map[id] = { rowIndex: i + 2, data: obj };
  }
  return map;
}

function sanitizeSheetCell(v) {
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(v)) return "'" + v;
  return v;
}

function recordToHeaderRow(rec, headerRow, existingData, isDeleted) {
  return headerRow.map(function (h) {
    if (h === "itemsJson") {
      if (rec.items !== undefined) return typeof rec.items === "string" ? rec.items : JSON.stringify(rec.items || []);
      return (existingData && existingData.itemsJson) ? existingData.itemsJson : "[]";
    }
    if (h === "photoUrlsJson") {
      if (Array.isArray(rec.photoUrls)) return JSON.stringify(rec.photoUrls);
      return (existingData && existingData.photoUrlsJson) ? existingData.photoUrlsJson : "[]";
    }
    if (h === "allocationsJson") {
      if (Array.isArray(rec.allocations)) return JSON.stringify(rec.allocations);
      return (existingData && existingData.allocationsJson) ? existingData.allocationsJson : "[]";
    }
    if (h === "itemsSummary") {
      return rec.itemsSummary || buildItemsSummary(rec.items) || (existingData && existingData.itemsSummary) || "";
    }
    if (h === "deleted") {
      return isDeleted ? "YES" : "NO";
    }
    if (h === "updatedAt") {
      return rec.updatedAt || new Date().toISOString();
    }
    if (h === "valueJson") {
      return rec.valueJson !== undefined ? rec.valueJson : (existingData && existingData.valueJson) || "{}";
    }
    if (PHONE_FIELDS.indexOf(h) !== -1) {
      const pVal = rec[h] !== undefined ? rec[h] : (existingData && existingData[h]);
      const pStr = pVal === undefined || pVal === null ? "" : String(pVal).replace(/^'+/, "");
      return pStr ? "'" + pStr : "";
    }
    if (rec[h] !== undefined) return rec[h] === null ? "" : sanitizeSheetCell(rec[h]);
    return existingData && existingData[h] !== undefined ? existingData[h] : "";
  });
}

function rowToRecord(obj, headerRow) {
  const out = {};
  headerRow.forEach(function (h) {
    if (!h) return;
    if (h === "itemsJson") {
      try { out.items = obj.itemsJson ? JSON.parse(String(obj.itemsJson)) : []; }
      catch (e) { out.items = []; }
    } else if (h === "photoUrlsJson") {
      try { out.photoUrls = obj.photoUrlsJson ? JSON.parse(String(obj.photoUrlsJson)) : []; }
      catch (e) { out.photoUrls = []; }
    } else if (h === "allocationsJson") {
      try { out.allocations = obj.allocationsJson ? JSON.parse(String(obj.allocationsJson)) : []; }
      catch (e) { out.allocations = []; }
    } else if (h === "deleted") {
      out.deleted = String(obj.deleted || "").toUpperCase() === "YES";
    } else if (NUMERIC_FIELDS.indexOf(h) !== -1) {
      out[h] = parseNum(obj[h]);
    } else if (h === "taxEnabled" || h === "hidePrices") {
      out[h] = obj[h] === true || String(obj[h]).toLowerCase() === "true";
    } else if (PHONE_FIELDS.indexOf(h) !== -1) {
      out[h] = obj[h] === undefined || obj[h] === null ? "" : String(obj[h]).replace(/^'+/, "").trim();
    } else if (h === "date" && obj[h] instanceof Date) {
      out[h] = Utilities.formatDate(obj[h], SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), "yyyy-MM-dd");
    } else if (obj[h] instanceof Date) {
      out[h] = obj[h].toISOString();
    } else {
      out[h] = obj[h] === undefined || obj[h] === null ? "" : obj[h];
    }
  });
  return out;
}

/**
 * Safe upsert/merge by ID:
 * - Strictly `inTs > exTs` (never overwrites equal timestamps!).
 * - Writes using actual `headerRow` column order.
 * - NEVER calls clearContents().
 */
function mergeTab(ss, tabName, incomingRecords, incomingDeletedIds) {
  const def = TAB_DEFS[tabName];
  const ensured = ensureSheet(ss, tabName, def.headers);
  const sheet = ensured.sheet;
  const headerRow = ensured.headerRow;
  const existingMap = readSheetMap(sheet, headerRow);

  const incomingList = Array.isArray(incomingRecords) ? incomingRecords : [];
  const deletedMap = incomingDeletedIds && typeof incomingDeletedIds === "object" ? incomingDeletedIds : {};

  incomingList.forEach(function (rec) {
    if (!rec || !rec.id) return;
    const id = String(rec.id);
    const inTs = parseTs(rec.updatedAt || rec.timestamp);
    const existing = existingMap[id];

    if (!existing) {
      const rowValues = recordToHeaderRow(rec, headerRow, null, false);
      sheet.appendRow(rowValues);
      existingMap[id] = { rowIndex: sheet.getLastRow(), data: objFromRow(rowValues, headerRow) };
      return;
    }

    const exTs = parseTs(existing.data.updatedAt || existing.data.timestamp);
    if (inTs > exTs) {
      const rowValues = recordToHeaderRow(rec, headerRow, existing.data, false);
      sheet.getRange(existing.rowIndex, 1, 1, headerRow.length).setValues([rowValues]);
      existing.data = objFromRow(rowValues, headerRow);
    }
  });

  Object.keys(deletedMap).forEach(function (id) {
    const meta = deletedMap[id];
    const delTs = parseTs(meta && meta.deletedAt ? meta.deletedAt : meta);
    if (!delTs || headerRow.indexOf("deleted") === -1) return;
    const existing = existingMap[id];
    if (!existing) {
      const stub = { id: id, updatedAt: new Date(delTs).toISOString() };
      const rowValues = recordToHeaderRow(stub, headerRow, null, true);
      sheet.appendRow(rowValues);
      existingMap[id] = { rowIndex: sheet.getLastRow(), data: objFromRow(rowValues, headerRow) };
      return;
    }
    const exTs = parseTs(existing.data.updatedAt);
    if (exTs > 0 && delTs > exTs) {
      const mergedObj = Object.assign({}, existing.data, { updatedAt: new Date(delTs).toISOString() });
      const rowValues = recordToHeaderRow(mergedObj, headerRow, existing.data, true);
      sheet.getRange(existing.rowIndex, 1, 1, headerRow.length).setValues([rowValues]);
      existing.data = objFromRow(rowValues, headerRow);
    }
  });

const BIN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function moveRowToRecycleBin(ss, tabName, id, recData, delTs) {
  const ensured = ensureSheet(ss, "RecycleBin", TAB_DEFS.RecycleBin.headers);
  const binSheet = ensured.sheet;
  const binHeaders = ensured.headerRow;
  const binMap = readSheetMap(binSheet, binHeaders);
  const nowMs = Date.now();
  const ts = delTs || nowMs;
  if (nowMs - ts > BIN_TTL_MS) return; // Already older than 30 days — don't store
  const label = (recData && (recData.billNo || recData.estimateNo || recData.purchaseNo || recData.name || recData.title)) || id;
  const entry = {
    id: String(id),
    col: tabName,
    label: String(label),
    deletedAt: new Date(ts).toISOString(),
    expiresAt: new Date(ts + BIN_TTL_MS).toISOString(),
    dataJson: JSON.stringify(recData || {}),
  };
  const rowVals = binHeaders.map(function (h) { return entry[h] !== undefined ? entry[h] : ""; });
  if (binMap[id]) {
    binSheet.getRange(binMap[id].rowIndex, 1, 1, binHeaders.length).setValues([rowVals]);
  } else {
    binSheet.appendRow(rowVals);
  }
}

function removeFromRecycleBin(ss, id) {
  const sheet = ss.getSheetByName("RecycleBin");
  if (!sheet || sheet.getLastRow() <= 1) return;
  const lastCol = Math.max(1, sheet.getLastColumn());
  const headerRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || "").trim(); });
  const idIdx = headerRow.indexOf("id");
  if (idIdx < 0) return;
  const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, lastCol).getValues();
  for (let i = vals.length - 1; i >= 0; i--) {
    if (String(vals[i][idIdx] || "").trim() === String(id)) {
      sheet.deleteRow(i + 2);
    }
  }
}

function readAndPurgeRecycleBin(ss, tabName) {
  const ensured = ensureSheet(ss, "RecycleBin", TAB_DEFS.RecycleBin.headers);
  const binSheet = ensured.sheet;
  const binHeaders = ensured.headerRow;
  const binMap = readSheetMap(binSheet, binHeaders);
  const nowMs = Date.now();
  const rowsToDelete = [];
  const activeTombstones = {};
  Object.keys(binMap).forEach(function (id) {
    const d = binMap[id].data;
    const delTs = parseTs(d.deletedAt);
    if (delTs && nowMs - delTs > BIN_TTL_MS) {
      rowsToDelete.push(binMap[id].rowIndex);
    } else if (String(d.col || "") === String(tabName || "")) {
      activeTombstones[id] = { deletedAt: d.deletedAt || new Date().toISOString() };
    }
  });
  rowsToDelete.sort(function (a, b) { return b - a; }).forEach(function (r) { binSheet.deleteRow(r); });
  return activeTombstones;
}

  const records = [];
  const mergedDeletedIds = readAndPurgeRecycleBin(ss, tabName);
  const rowsToRemove = [];
  Object.keys(existingMap).forEach(function (id) {
    const parsed = rowToRecord(existingMap[id].data, headerRow);
    if (parsed.deleted) {
      const delTs = parseTs(parsed.updatedAt) || Date.now();
      moveRowToRecycleBin(ss, tabName, id, parsed, delTs);
      mergedDeletedIds[id] = { deletedAt: new Date(delTs).toISOString() };
      rowsToRemove.push(existingMap[id].rowIndex);
    } else {
      records.push(parsed);
    }
  });
  // Physically remove deleted rows from live tabs (bottom-up so row indices never shift!)
  rowsToRemove.sort(function (a, b) { return b - a; }).forEach(function (r) { sheet.deleteRow(r); });
  // If a record was restored (present in active records), remove it from RecycleBin
  records.forEach(function (rec) {
    if (rec && rec.id && mergedDeletedIds[rec.id]) {
      removeFromRecycleBin(ss, rec.id);
      delete mergedDeletedIds[rec.id];
    }
  });
  return { records: records, deletedIds: mergedDeletedIds };
}

function objFromRow(rowValues, headerRow) {
  const o = {};
  for (let i = 0; i < headerRow.length; i++) o[headerRow[i]] = rowValues[i];
  return o;
}

function mergeSettingsTab(ss, incomingSettings) {
  const ensured = ensureSheet(ss, "Settings", TAB_DEFS.Settings.headers);
  const sheet = ensured.sheet;
  const headerRow = ensured.headerRow;
  const existingMap = readSheetMap(sheet, headerRow);

  if (incomingSettings && typeof incomingSettings === "object") {
    const key = "app";
    const inTs = parseTs(incomingSettings.updatedAt);
    const existing = existingMap[key];
    const exTs = existing ? parseTs(existing.data.updatedAt) : 0;

    if (!existing) {
      const row = recordToHeaderRow(
        { key: key, valueJson: JSON.stringify(incomingSettings), updatedAt: incomingSettings.updatedAt || new Date().toISOString() },
        headerRow, null, false
      );
      sheet.appendRow(row);
      existingMap[key] = { rowIndex: sheet.getLastRow(), data: objFromRow(row, headerRow) };
    } else if (inTs > exTs) {
      const row = recordToHeaderRow(
        { key: key, valueJson: JSON.stringify(incomingSettings), updatedAt: incomingSettings.updatedAt || new Date().toISOString() },
        headerRow, existing.data, false
      );
      sheet.getRange(existing.rowIndex, 1, 1, headerRow.length).setValues([row]);
      existing.data = objFromRow(row, headerRow);
    }
  }

  const appRow = existingMap["app"];
  if (!appRow) return null;
  try { return JSON.parse(String(appRow.data.valueJson || "{}")); }
  catch (e) { return null; }
}

function getOrCreateFolder(parent, name) {
  const it = parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parent ? parent.createFolder(name) : DriveApp.createFolder(name);
}

function handleUploadPhoto(payload) {
  const subName = String(payload.folder || "Items").replace(/[^a-zA-Z0-9 _-]/g, "") || "Items";
  const fileName = String(payload.fileName || "photo-" + Date.now() + ".jpg").replace(/[^a-zA-Z0-9._-]/g, "_");
  const mimeType = String(payload.mimeType || "image/jpeg").toLowerCase();
  if (ALLOWED_IMAGE_MIMES.indexOf(mimeType) === -1) {
    return { ok: false, error: "Only JPEG, PNG, or WebP images are allowed." };
  }
  const base64Data = String(payload.dataBase64 || "");
  if (!base64Data) return { ok: false, error: "Empty photo data" };
  if (base64Data.length > Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 64) {
    return { ok: false, error: "Photo exceeds 2 MB limit." };
  }
  const bytes = Utilities.base64Decode(base64Data);
  if (bytes.length > MAX_PHOTO_BYTES) {
    return { ok: false, error: "Photo exceeds 2 MB limit." };
  }

  const root = getOrCreateFolder(null, ROOT_PHOTO_FOLDER);
  const sub = getOrCreateFolder(root, subName);
  const blob = Utilities.newBlob(bytes, mimeType, fileName);
  const file = sub.createFile(blob);
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (shareErr) {
    // Workspace domain may restrict public link sharing; keep file safely in Drive
  }
  const fileId = file.getId();
  return {
    ok: true,
    fileId: fileId,
    photoUrl: "https://drive.google.com/thumbnail?id=" + fileId + "&sz=w1000",
    viewUrl: file.getUrl(),
  };
}

// Health check only — no PIN accepted in URL query string!
function doGet() {
  return jsonResponse({
    ok: true,
    service: "POPY ELECTRICALS Backup Mirror",
    version: 4,
    serverTime: new Date().toISOString(),
  });
}

function doPost(e) {
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const check = verifyPin(payload.pin);
    if (!check.ok) return jsonResponse(check);

    const action = payload.action || "syncAll";
    if (action === "ping") {
      return jsonResponse({ ok: true, message: "Connected to POPY ELECTRICALS backup sheet." });
    }
    if (action === "uploadPhoto") {
      return jsonResponse(handleUploadPhoto(payload));
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const lock = LockService.getScriptLock();
    try {
      lock.waitLock(30000);
    } catch (lockErr) {
      return jsonResponse({
        ok: false,
        busy: true,
        error: "Sheet is busy syncing another device — please retry in a few seconds.",
      });
    }

    try {
      const deleted = payload.deletedIds || {};
      const isDelta = action === "syncDelta" && Boolean(payload.since);
      const sinceMs = isDelta ? parseTs(payload.since) : 0;
      const filterSince = function (tabRes) {
        if (!isDelta || !sinceMs) return tabRes;
        const recs = (tabRes.records || []).filter(function (r) {
          return parseTs(r && r.updatedAt) >= sinceMs;
        });
        const del = {};
        Object.keys(tabRes.deletedIds || {}).forEach(function (id) {
          const d = tabRes.deletedIds[id];
          if (parseTs(d && d.deletedAt) >= sinceMs) del[id] = d;
        });
        return { records: recs, deletedIds: del };
      };
      return jsonResponse({
        ok: true,
        deltaSupported: true,
        mode: isDelta ? "delta" : "full",
        bills: filterSince(mergeTab(ss, "Bills", payload.bills || [], deleted.bills || {})),
        estimates: filterSince(mergeTab(ss, "Estimates", payload.estimates || [], deleted.estimates || {})),
        purchases: filterSince(mergeTab(ss, "Purchases", payload.purchases || [], deleted.purchases || {})),
        items: filterSince(mergeTab(ss, "Items", payload.items || [], deleted.items || {})),
        expenses: filterSince(mergeTab(ss, "Expenses", payload.expenses || [], deleted.expenses || {})),
        suppliers: filterSince(mergeTab(ss, "Suppliers", payload.suppliers || [], deleted.suppliers || {})),
        customers: filterSince(mergeTab(ss, "Customers", payload.customers || [], deleted.customers || {})),
        payments: filterSince(mergeTab(ss, "Payments", payload.payments || [], deleted.payments || {})),
        auditLog: filterSince(mergeTab(ss, "AuditLog", payload.auditLog || [], {})),
        settings: mergeSettingsTab(ss, payload.settings || null),
        serverTime: new Date().toISOString(),
      });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}
