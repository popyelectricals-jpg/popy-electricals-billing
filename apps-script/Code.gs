/**
 * POPY ELECTRICALS — Google Sheets Backup Mirror + Google Drive Photo Uploads (v2)
 *
 * Linked Sheet ID: 10MB5eKanYr-o3cC4-sJhGaHoTCLmws-O_HqU8B4_R2Q
 *
 * Setup / Update steps:
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Replace all code in Code.gs with this file and click Save.
 * 3. Confirm TEAM_PIN is set under Project Settings -> Script Properties.
 * 4. Click Deploy -> Manage deployments -> Edit (pencil) -> Version: New version -> Deploy.
 *    (First time after v2 update, Google may ask you to re-authorize Drive access for photo uploads.)
 *
 * Data-safety & security guarantees:
 * - Verifies TEAM_PIN from Script Properties on EVERY request.
 * - Brute-force lockout via CacheService (5 wrong attempts -> 15-minute lock).
 * - NEVER calls clearContents() on any tab.
 * - Auto-generates stable IDs for manual rows pasted directly into the Items tab.
 * - Stores single-line human-readable `itemsSummary` alongside `itemsJson`.
 * - Stores compressed photos in Google Drive folders under "POPY ELECTRICALS Photos".
 */

const TAB_DEFS = {
  Bills: {
    key: "bills",
    headers: [
      "id",
      "billNo",
      "date",
      "customerName",
      "customerPhone",
      "itemsSummary",
      "itemsJson",
      "subtotal",
      "discountType",
      "discountValue",
      "discountAmount",
      "taxEnabled",
      "gstRate",
      "cgst",
      "sgst",
      "total",
      "paidAmount",
      "balanceDue",
      "paymentMethod",
      "status",
      "photoUrl",
      "note",
      "updatedAt",
      "deleted",
    ],
  },
  Estimates: {
    key: "estimates",
    headers: [
      "id",
      "estimateNo",
      "date",
      "customerName",
      "customerPhone",
      "itemsSummary",
      "itemsJson",
      "subtotal",
      "discountType",
      "discountValue",
      "discountAmount",
      "taxEnabled",
      "gstRate",
      "cgst",
      "sgst",
      "total",
      "status",
      "convertedBillId",
      "note",
      "updatedAt",
      "deleted",
    ],
  },
  Purchases: {
    key: "purchases",
    headers: [
      "id",
      "purchaseNo",
      "supplierBillNo",
      "date",
      "supplierName",
      "supplierPhone",
      "itemsSummary",
      "itemsJson",
      "subtotal",
      "discountType",
      "discountValue",
      "discountAmount",
      "taxEnabled",
      "gstRate",
      "cgst",
      "sgst",
      "total",
      "paidAmount",
      "balanceDue",
      "paymentMethod",
      "status",
      "photoUrl",
      "note",
      "updatedAt",
      "deleted",
    ],
  },
  Items: {
    key: "items",
    headers: [
      "id",
      "name",
      "sku",
      "category",
      "unit",
      "mrp",
      "price",
      "stock",
      "lowStock",
      "gstRate",
      "warranty",
      "photoUrl",
      "updatedAt",
      "deleted",
    ],
  },
  Expenses: {
    key: "expenses",
    headers: [
      "id",
      "date",
      "category",
      "title",
      "amount",
      "paymentMethod",
      "note",
      "updatedAt",
      "deleted",
    ],
  },
  AuditLog: {
    key: "auditLog",
    headers: ["id", "timestamp", "actor", "action", "entityType", "entityId", "summary"],
  },
  Settings: {
    key: "settings",
    headers: ["key", "valueJson", "updatedAt"],
  },
};

const MAX_PIN_ATTEMPTS = 5;
const LOCKOUT_SECONDS = 900; // 15 minutes
const ROOT_PHOTO_FOLDER = "POPY ELECTRICALS Photos";

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function getExpectedPin() {
  return String(PropertiesService.getScriptProperties().getProperty("TEAM_PIN") || "").trim();
}

function verifyPin(providedPin) {
  const cache = CacheService.getScriptCache();
  const lockKey = "popy_pin_locked";
  const triesKey = "popy_pin_tries";

  if (cache.get(lockKey)) {
    return {
      ok: false,
      error: "Too many wrong PIN attempts. Sync temporarily locked for 15 minutes.",
      locked: true,
    };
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
      return {
        ok: false,
        error: "Too many wrong PIN attempts. Sync locked for 15 minutes.",
        locked: true,
      };
    }
    return {
      ok: false,
      error: "Invalid TEAM_PIN (" + (MAX_PIN_ATTEMPTS - tries) + " attempts remaining).",
    };
  }

  cache.remove(triesKey);
  return { ok: true };
}

function buildItemsSummary(items) {
  const list = Array.isArray(items) ? items : [];
  return list
    .filter(function (l) {
      return l && l.name;
    })
    .map(function (l) {
      const qty = Number(l.qty || 0);
      const price = Number(l.price || 0);
      const war = l.warranty ? " [" + l.warranty + "]" : "";
      return l.name + " x" + qty + " @₹" + price + war;
    })
    .join(" | ");
}

function slugId(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function ensureSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    return sheet;
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    return sheet;
  }
  // Ensure new v2 columns exist at header row without touching existing data
  const existingCols = sheet.getLastColumn();
  if (existingCols < headers.length) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return sheet;
}

function rowValuesToObj(rowValues, headers) {
  const o = {};
  for (let i = 0; i < headers.length; i++) o[headers[i]] = rowValues[i];
  return o;
}

function readSheetMap(sheet, headers) {
  const lastRow = sheet.getLastRow();
  const map = {};
  if (lastRow <= 1) return map;

  const numCols = headers.length;
  const headerRow = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(function (h) {
    return String(h || "").trim();
  });
  const values = sheet.getRange(2, 1, lastRow - 1, Math.max(numCols, headerRow.length)).getValues();

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const obj = {};
    for (let c = 0; c < numCols; c++) {
      const h = headers[c];
      const colIdx = headerRow.indexOf(h);
      obj[h] = colIdx >= 0 ? row[colIdx] : "";
    }

    let id = String(obj.id || "").trim();
    // Auto-generate stable ID for manual rows pasted directly into the Items tab!
    if (!id) {
      const seed = obj.name || obj.sku || obj.billNo || obj.purchaseNo || obj.title;
      if (!seed) continue;
      id = "sheet-" + slugId(seed) + "-" + (i + 2);
      obj.id = id;
      if (!obj.updatedAt) obj.updatedAt = new Date().toISOString();
      sheet.getRange(i + 2, 1).setValue(id);
    }

    map[id] = { rowIndex: i + 2, data: obj };
  }
  return map;
}

function parseTs(val) {
  if (!val) return 0;
  if (typeof val === "number") return val;
  const t = Date.parse(String(val));
  return isNaN(t) ? 0 : t;
}

function recordToRow(rec, headers, isDeleted) {
  return headers.map(function (h) {
    if (h === "itemsJson") {
      return typeof rec.items === "string" ? rec.items : JSON.stringify(rec.items || []);
    }
    if (h === "itemsSummary") {
      return rec.itemsSummary || buildItemsSummary(rec.items);
    }
    if (h === "deleted") {
      return isDeleted ? "YES" : "NO";
    }
    if (h === "updatedAt") {
      return rec.updatedAt || new Date().toISOString();
    }
    const v = rec[h];
    return v === undefined || v === null ? "" : v;
  });
}

function rowToRecord(obj, headers) {
  const out = {};
  headers.forEach(function (h) {
    if (h === "itemsJson") {
      try {
        out.items = obj.itemsJson ? JSON.parse(String(obj.itemsJson)) : [];
      } catch (e) {
        out.items = [];
      }
    } else if (h === "deleted") {
      out.deleted = String(obj.deleted || "").toUpperCase() === "YES";
    } else if (
      [
        "subtotal",
        "discountValue",
        "discountAmount",
        "gstRate",
        "cgst",
        "sgst",
        "total",
        "paidAmount",
        "balanceDue",
        "mrp",
        "price",
        "stock",
        "lowStock",
        "amount",
      ].indexOf(h) !== -1
    ) {
      out[h] = Number(obj[h] || 0);
    } else if (h === "taxEnabled") {
      out[h] = obj[h] === true || String(obj[h]).toLowerCase() === "true";
    } else {
      out[h] = obj[h] === undefined || obj[h] === null ? "" : obj[h];
    }
  });
  return out;
}

function normalizeSheetItem(item) {
  if (!item || typeof item !== "object") return item;
  const idStr = String(item.id || "").trim();
  const nameStr = String(item.name || "").trim();
  const skuStr = String(item.sku || "").trim();
  if (!nameStr && idStr && !/^sheet-|^item-/i.test(idStr)) {
    item.name = idStr;
  } else if (nameStr && idStr && !/^sheet-|^item-/i.test(idStr) && skuStr.match(/^(?:INR|RS\.?|₹)\s*[\d,]/i)) {
    if (nameStr.toLowerCase().indexOf(idStr.toLowerCase()) === -1) {
      item.name = (idStr + " " + nameStr).trim();
    }
  }
  const m = skuStr.match(/^(?:INR|RS\.?|₹)\s*([\d,]+(?:\.\d+)?)$/i);
  if (m) {
    const parsed = Number(m[1].replace(/,/g, ""));
    if (!isNaN(parsed) && parsed > 0) {
      if (!item.price || Number(item.price) <= 0) item.price = parsed;
      if (!item.mrp || Number(item.mrp) <= 0) item.mrp = parsed;
    }
    item.sku = "";
  }
  if (!item.unit) item.unit = "pcs";
  if (!item.category) item.category = "General";
  return item;
}

/**
 * Upsert/merge records by ID — NEVER calls clearContents().
 */
function mergeTab(ss, tabName, incomingRecords, incomingDeletedIds) {
  const def = TAB_DEFS[tabName];
  const headers = def.headers;
  const sheet = ensureSheet(ss, tabName, headers);
  const existingMap = readSheetMap(sheet, headers);

  const incomingList = Array.isArray(incomingRecords) ? incomingRecords : [];
  const deletedMap = incomingDeletedIds && typeof incomingDeletedIds === "object" ? incomingDeletedIds : {};

  incomingList.forEach(function (rec) {
    if (!rec || !rec.id) return;
    const id = String(rec.id);
    const inTs = parseTs(rec.updatedAt || rec.timestamp);
    const existing = existingMap[id];

    if (!existing) {
      const rowValues = recordToRow(rec, headers, false);
      sheet.appendRow(rowValues);
      existingMap[id] = {
        rowIndex: sheet.getLastRow(),
        data: rowValuesToObj(rowValues, headers),
      };
      return;
    }

    const exTs = parseTs(existing.data.updatedAt || existing.data.timestamp);
    if (inTs >= exTs) {
      const rowValues = recordToRow(rec, headers, false);
      sheet.getRange(existing.rowIndex, 1, 1, headers.length).setValues([rowValues]);
      existing.data = rowValuesToObj(rowValues, headers);
    }
  });

  Object.keys(deletedMap).forEach(function (id) {
    const meta = deletedMap[id];
    const delTs = parseTs(meta && meta.deletedAt ? meta.deletedAt : meta);
    if (!delTs) return;
    const existing = existingMap[id];
    if (!existing) {
      if (headers.indexOf("deleted") === -1) return;
      const stub = { id: id, updatedAt: new Date(delTs).toISOString() };
      const rowValues = recordToRow(stub, headers, true);
      sheet.appendRow(rowValues);
      existingMap[id] = {
        rowIndex: sheet.getLastRow(),
        data: rowValuesToObj(rowValues, headers),
      };
      return;
    }
    if (headers.indexOf("deleted") === -1) return;
    const exTs = parseTs(existing.data.updatedAt);
    if (delTs >= exTs) {
      const mergedObj = Object.assign({}, existing.data, {
        updatedAt: new Date(delTs).toISOString(),
      });
      const rowValues = recordToRow(mergedObj, headers, true);
      sheet.getRange(existing.rowIndex, 1, 1, headers.length).setValues([rowValues]);
      existing.data = rowValuesToObj(rowValues, headers);
    }
  });

  const records = [];
  const mergedDeletedIds = {};
  Object.keys(existingMap).forEach(function (id) {
    const parsed = rowToRecord(existingMap[id].data, headers);
    if (parsed.deleted) {
      mergedDeletedIds[id] = { deletedAt: parsed.updatedAt || new Date().toISOString() };
    } else {
      records.push(tabName === "Items" ? normalizeSheetItem(parsed) : parsed);
    }
  });

  return { records: records, deletedIds: mergedDeletedIds };
}

function mergeSettingsTab(ss, incomingSettings) {
  const def = TAB_DEFS.Settings;
  const sheet = ensureSheet(ss, "Settings", def.headers);
  const existingMap = readSheetMap(sheet, def.headers);

  if (incomingSettings && typeof incomingSettings === "object") {
    const key = "app";
    const inTs = parseTs(incomingSettings.updatedAt);
    const existing = existingMap[key];
    const exTs = existing ? parseTs(existing.data.updatedAt) : 0;

    if (!existing) {
      const row = [key, JSON.stringify(incomingSettings), incomingSettings.updatedAt || new Date().toISOString()];
      sheet.appendRow(row);
      existingMap[key] = { rowIndex: sheet.getLastRow(), data: rowValuesToObj(row, def.headers) };
    } else if (inTs >= exTs) {
      const row = [key, JSON.stringify(incomingSettings), incomingSettings.updatedAt || new Date().toISOString()];
      sheet.getRange(existing.rowIndex, 1, 1, def.headers.length).setValues([row]);
      existing.data = rowValuesToObj(row, def.headers);
    }
  }

  const appRow = existingMap["app"];
  if (!appRow) return null;
  try {
    return JSON.parse(String(appRow.data.valueJson || "{}"));
  } catch (e) {
    return null;
  }
}

function getOrCreateFolder(parent, name) {
  const it = parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parent ? parent.createFolder(name) : DriveApp.createFolder(name);
}

function handleUploadPhoto(payload) {
  const subName = String(payload.folder || "Items").replace(/[^a-zA-Z0-9 _-]/g, "");
  const fileName = String(payload.fileName || "photo-" + Date.now() + ".jpg");
  const mimeType = String(payload.mimeType || "image/jpeg");
  const base64Data = String(payload.dataBase64 || "");
  if (!base64Data) return { ok: false, error: "Empty photo data" };

  const root = getOrCreateFolder(null, ROOT_PHOTO_FOLDER);
  const sub = getOrCreateFolder(root, subName);
  const bytes = Utilities.base64Decode(base64Data);
  const blob = Utilities.newBlob(bytes, mimeType, fileName);
  const file = sub.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  const fileId = file.getId();
  return {
    ok: true,
    fileId: fileId,
    photoUrl: "https://drive.google.com/thumbnail?id=" + fileId + "&sz=w1000",
    viewUrl: file.getUrl(),
  };
}

function doGet(e) {
  const pin = (e && e.parameter && e.parameter.pin) || "";
  const check = verifyPin(pin);
  if (!check.ok) return jsonResponse(check);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return jsonResponse({
    ok: true,
    bills: mergeTab(ss, "Bills", [], {}),
    estimates: mergeTab(ss, "Estimates", [], {}),
    purchases: mergeTab(ss, "Purchases", [], {}),
    items: mergeTab(ss, "Items", [], {}),
    expenses: mergeTab(ss, "Expenses", [], {}),
    auditLog: mergeTab(ss, "AuditLog", [], {}),
    settings: mergeSettingsTab(ss, null),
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
    lock.waitLock(12000);

    try {
      const deleted = payload.deletedIds || {};
      const res = {
        ok: true,
        bills: mergeTab(ss, "Bills", payload.bills || [], deleted.bills || {}),
        estimates: mergeTab(ss, "Estimates", payload.estimates || [], deleted.estimates || {}),
        purchases: mergeTab(ss, "Purchases", payload.purchases || [], deleted.purchases || {}),
        items: mergeTab(ss, "Items", payload.items || [], deleted.items || {}),
        expenses: mergeTab(ss, "Expenses", payload.expenses || [], deleted.expenses || {}),
        auditLog: mergeTab(ss, "AuditLog", payload.auditLog || [], {}),
        settings: mergeSettingsTab(ss, payload.settings || null),
        serverTime: new Date().toISOString(),
      };
      return jsonResponse(res);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}
