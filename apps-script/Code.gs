/**
 * POPY ELECTRICALS — Google Sheets Automatic Backup Mirror (Apps Script)
 *
 * Linked Sheet ID: 10MB5eKanYr-o3cC4-sJhGaHoTCLmws-O_HqU8B4_R2Q
 *
 * Setup steps:
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Delete any code in Code.gs and paste this entire file. Click Save.
 * 3. Go to Project Settings (gear icon) -> Script Properties -> Add script property:
 *      Property: TEAM_PIN
 *      Value:    <your chosen secret passcode (6-8+ chars recommended)>
 * 4. Click Deploy -> New deployment -> Select type: Web app
 *      Execute as:      Me
 *      Who has access:  Anyone
 *    Click Deploy, authorize, and copy the Web App URL (ends with /exec).
 * 5. Paste the /exec URL into config.js (googleSheets.webAppUrl) OR inside the app's Settings.
 *
 * Security & Data Safety guarantees:
 * - Verifies TEAM_PIN from Script Properties on EVERY request.
 * - Brute-force lockout via CacheService (5 wrong attempts -> 15-minute lock).
 * - NEVER calls clearContents() on any tab.
 * - Upserts/merges rows by ID using newest updatedAt timestamp.
 * - Respects delete tombstones (deletedIds map with deletedAt timestamps).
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
    return {
      ok: false,
      error: "TEAM_PIN is not configured in Google Apps Script Properties.",
    };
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
  }
  return sheet;
}

function readSheetMap(sheet, headers) {
  const lastRow = sheet.getLastRow();
  const map = {};
  if (lastRow <= 1) return map;

  const numCols = headers.length;
  const values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const id = String(row[0] || "").trim();
    if (!id) continue;
    const obj = {};
    for (let c = 0; c < numCols; c++) {
      obj[headers[c]] = row[c];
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

  // 1. Apply incoming live records (only if newer or absent)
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

  // 2. Apply delete tombstones (mark deleted = YES only if deletedAt >= existing updatedAt)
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

  // 3. Return merged records + tombstones
  const records = [];
  const mergedDeletedIds = {};
  Object.keys(existingMap).forEach(function (id) {
    const parsed = rowToRecord(existingMap[id].data, headers);
    if (parsed.deleted) {
      mergedDeletedIds[id] = { deletedAt: parsed.updatedAt || new Date().toISOString() };
    } else {
      records.push(parsed);
    }
  });

  return { records: records, deletedIds: mergedDeletedIds };
}

function rowValuesToObj(rowValues, headers) {
  const o = {};
  for (let i = 0; i < headers.length; i++) o[headers[i]] = rowValues[i];
  return o;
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

function doGet(e) {
  const pin = (e && e.parameter && e.parameter.pin) || "";
  const check = verifyPin(pin);
  if (!check.ok) return jsonResponse(check);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return jsonResponse({
    ok: true,
    bills: mergeTab(ss, "Bills", [], {}),
    estimates: mergeTab(ss, "Estimates", [], {}),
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

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);

    try {
      const action = payload.action || "syncAll";
      if (action === "ping") {
        return jsonResponse({ ok: true, message: "Connected to POPY ELECTRICALS backup sheet." });
      }

      const deleted = payload.deletedIds || {};
      const res = {
        ok: true,
        bills: mergeTab(ss, "Bills", payload.bills || [], deleted.bills || {}),
        estimates: mergeTab(ss, "Estimates", payload.estimates || [], deleted.estimates || {}),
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
