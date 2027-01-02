/**
 * Automated Verification Suite for POPY ELECTRICALS (v2)
 * Run: node tests/sync-tests.js
 */
const assert = require("assert");
const db = require("../db.js");

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log("PASS:", name);
}

test("1. Empty remote snapshot preserves all local records", () => {
  const local = [
    { id: "b1", billNo: "PE-001", total: 500, updatedAt: "2026-12-29T10:00:00.000Z" },
    { id: "b2", billNo: "PE-002", total: 950, updatedAt: "2026-12-29T10:05:00.000Z" },
  ];
  const res = db.mergeRecords(local, [], {}, {});
  assert.strictEqual(res.records.length, 2);
});

test("2. Newest updatedAt timestamp wins on conflict", () => {
  const local = [{ id: "b1", total: 500, customerName: "Old", updatedAt: "2026-12-29T10:00:00.000Z" }];
  const remote = [{ id: "b1", total: 750, customerName: "New", updatedAt: "2026-12-29T10:10:00.000Z" }];
  assert.strictEqual(db.mergeRecords(local, remote, {}, {}).records[0].total, 750);
  assert.strictEqual(db.mergeRecords(remote, local, {}, {}).records[0].total, 750);
});

test("3. Delete tombstones prevent stale cached records from resurrecting", () => {
  const stale = [{ id: "b9", billNo: "PE-009", total: 1200, updatedAt: "2026-12-29T09:00:00.000Z" }];
  const del = { b9: { deletedAt: "2026-12-29T10:00:00.000Z" } };
  const res = db.mergeRecords([], stale, del, {});
  assert.strictEqual(res.records.length, 0);
  assert.ok(res.deletedIds.b9);
});

test("4. Newer JSON restore (updatedAt > deletedAt) overrides delete tombstone", () => {
  const del = { b9: { deletedAt: "2026-12-29T10:00:00.000Z" } };
  const restored = [{ id: "b9", billNo: "PE-009", total: 1200, updatedAt: "2026-12-29T11:00:00.000Z" }];
  const res = db.mergeRecords([], restored, del, {});
  assert.strictEqual(res.records.length, 1);
  assert.strictEqual(res.deletedIds.b9, undefined);
});

test("5. Cross-phone merge preserves unique records across all collections incl. purchases", () => {
  const phoneA = db.normalizeState({
    bills: [{ id: "a1", billNo: "PE-001", total: 400, updatedAt: "2026-12-29T10:00:00.000Z" }],
    purchases: [{ id: "p1", purchaseNo: "PUR-001", total: 2000, updatedAt: "2026-12-29T10:01:00.000Z" }],
    items: [{ id: "i1", name: "LED Bulb 9W", stock: 50, updatedAt: "2026-12-29T10:00:00.000Z" }],
    settings: { upiId: "popy@okaxis", updatedAt: "2026-12-29T10:05:00.000Z" },
  });
  const phoneB = db.normalizeState({
    bills: [{ id: "b1", billNo: "PE-002", total: 850, updatedAt: "2026-12-29T10:02:00.000Z" }],
    estimates: [{ id: "est1", estimateNo: "EST-001", total: 3000, updatedAt: "2026-12-29T10:03:00.000Z" }],
    purchases: [{ id: "p2", purchaseNo: "PUR-002", total: 5000, updatedAt: "2026-12-29T10:04:00.000Z" }],
    settings: { upiId: "", updatedAt: "2026-12-29T09:00:00.000Z" },
  });
  const merged = db.mergeStates(phoneA, phoneB);
  assert.strictEqual(merged.bills.length, 2);
  assert.strictEqual(merged.purchases.length, 2);
  assert.strictEqual(merged.estimates.length, 1);
  assert.strictEqual(merged.settings.upiId, "popy@okaxis");
});

test("6. Sale bill deducts stock, edit adjusts delta, cancel restores stock", () => {
  const catalog = [{ id: "bulb", name: "LED 9W", stock: 50 }];
  const b1 = { status: "Active", items: [{ itemId: "bulb", qty: 5 }] };
  const s1 = db.applyStockDeltas(catalog, db.computeStockDeltas(null, b1));
  assert.strictEqual(s1.items[0].stock, 45);
  const b2 = { status: "Active", items: [{ itemId: "bulb", qty: 8 }] };
  const s2 = db.applyStockDeltas(s1.items, db.computeStockDeltas(b1, b2));
  assert.strictEqual(s2.items[0].stock, 42);
  const s3 = db.applyStockDeltas(s2.items, db.computeStockDeltas(b2, { ...b2, status: "Cancelled" }));
  assert.strictEqual(s3.items[0].stock, 50);
});

test("7. Purchase bill ADDS stock, edit adjusts delta, cancel reverses stock", () => {
  const catalog = [{ id: "fan", name: "Ceiling Fan", stock: 10 }];
  const p1 = { status: "Active", items: [{ itemId: "fan", qty: 6 }] };
  const s1 = db.applyStockDeltas(catalog, db.computePurchaseStockDeltas(null, p1));
  assert.strictEqual(s1.items[0].stock, 16);
  const p2 = { status: "Active", items: [{ itemId: "fan", qty: 10 }] };
  const s2 = db.applyStockDeltas(s1.items, db.computePurchaseStockDeltas(p1, p2));
  assert.strictEqual(s2.items[0].stock, 20);
  const s3 = db.applyStockDeltas(s2.items, db.computePurchaseStockDeltas(p2, { ...p2, status: "Cancelled" }));
  assert.strictEqual(s3.items[0].stock, 10);
});

test("8. Single-line itemsSummary formats cleanly for Google Sheets", () => {
  const summary = db.buildItemsSummary([
    { name: "LED Bulb 9W", qty: 2, price: 95, warranty: "1y" },
    { name: "Switch 6A", qty: 10, price: 32 },
  ]);
  assert.strictEqual(summary, "LED Bulb 9W x2 @₹95 [1y] | Switch 6A x10 @₹32");
});

test("9. Warranty expiry calculates accurately for months & years", () => {
  assert.strictEqual(db.computeWarrantyUntil("2026-12-30", "1y"), "2027-12-30");
  assert.strictEqual(db.computeWarrantyUntil("2026-01-15", "6m"), "2026-07-15");
});

test("10. Smart low-stock reorder ranks highest-selling low-stock items first", () => {
  const today = new Date().toISOString().slice(0, 10);
  const items = [
    { id: "slow", name: "Slow Item", stock: 2, lowStock: 5 },
    { id: "fast", name: "Fast Wire", stock: 3, lowStock: 5 },
    { id: "plenty", name: "Plenty", stock: 100, lowStock: 10 },
  ];
  const bills = [{ status: "Active", date: today, items: [{ itemId: "fast", qty: 20 }, { itemId: "slow", qty: 1 }] }];
  const ranked = db.rankLowStockItems(items, bills, 30);
  assert.strictEqual(ranked.length, 2);
  assert.strictEqual(ranked[0].id, "fast");
  assert.strictEqual(ranked[0].priority, "Urgent");
  assert.ok(ranked[0].suggestedQty >= 17);
});

test("11. Messy Google Sheet item row (name in id, INR price in sku) normalizes cleanly", () => {
  const clean = db.normalizeItemRecord({
    id: "SUJATA-SUPERMIX MIXI",
    name: "",
    sku: "INR 6600.00",
    price: 0,
    mrp: 0,
    stock: 0,
  });
  assert.strictEqual(clean.name, "SUJATA-SUPERMIX MIXI");
  assert.strictEqual(clean.price, 6600);
  assert.strictEqual(clean.mrp, 6600);
  assert.strictEqual(clean.sku, "");
  assert.strictEqual(clean.unit, "pcs");
});

test("12. Indian Rupee amount-in-words formats accurately", () => {
  assert.strictEqual(db.numberToIndianWords(3080), "Rupees Three Thousand Eighty Only");
  assert.strictEqual(db.numberToIndianWords(125450), "Rupees One Lakh Twenty Five Thousand Four Hundred Fifty Only");
  assert.strictEqual(db.numberToIndianWords(0), "Rupees Zero Only");
});

test("13. Low-stock detector ignores un-configured imported items (stock=0, lowStock=0)", () => {
  const items = [
    { id: "imported-1", name: "Unstocked Item", stock: 0, lowStock: 0 },
    { id: "configured-low", name: "Configured Item", stock: 2, lowStock: 5 },
  ];
  const ranked = db.rankLowStockItems(items, [], 30);
  assert.strictEqual(ranked.length, 1);
  assert.strictEqual(ranked[0].id, "configured-low");
});

test("14. Party running ledger calculates opening balance, bills, payments & commission accurately", () => {
  const party = { id: "cust-1", name: "Rajesh Electrician", phone: "9876543210", openingBalance: 1000 };
  const state = db.normalizeState({
    bills: [
      { id: "b1", billNo: "PE-001", date: "2026-12-20", customerId: "cust-1", total: 2500, paidAmount: 500, commissionAmount: 125, status: "Active" },
    ],
    payments: [
      { id: "pay1", date: "2026-12-25", partyType: "customer", partyId: "cust-1", amount: 1200, method: "Cheque", reference: "CHQ-88" },
    ],
  });
  const ledger = db.computePartyLedger(party, "customer", state);
  assert.strictEqual(ledger.totalBilled, 3500);
  assert.strictEqual(ledger.totalPaid, 1700);
  assert.strictEqual(ledger.balanceDue, 1800);
  assert.strictEqual(ledger.totalCommission, 125);
  assert.strictEqual(ledger.timeline.length, 4);
  assert.strictEqual(ledger.timeline[ledger.timeline.length - 1].runningBalance, 1800);
});

test("15. Last-sold price memory returns latest customer-specific rate", () => {
  const bills = [
    { id: "b1", billNo: "PE-001", date: "2026-12-01", customerId: "cust-1", status: "Active", items: [{ itemId: "wire-1", price: 1850 }] },
    { id: "b2", billNo: "PE-005", date: "2026-12-15", customerId: "cust-1", status: "Active", items: [{ itemId: "wire-1", price: 1790 }] },
    { id: "b3", billNo: "PE-009", date: "2026-12-20", customerId: "cust-2", status: "Active", items: [{ itemId: "wire-1", price: 1900 }] },
  ];
  const last = db.getLastSoldPrice("cust-1", "", "wire-1", bills);
  assert.ok(last);
  assert.strictEqual(last.price, 1790);
  assert.strictEqual(last.billNo, "PE-005");
});

test("16. Alphabetical search sort puts prefix matches first then A-Z", () => {
  const items = [
    { name: "Zebra Switch" },
    { name: "Alpha LED" },
    { name: "LED Bulb 9W" },
    { name: "Beta LED" },
    { name: "LED Tube 20W" },
  ];
  const sorted = db.sortSearchAlpha(items, "led", (i) => i.name);
  assert.deepStrictEqual(
    sorted.map((i) => i.name),
    ["LED Bulb 9W", "LED Tube 20W", "Alpha LED", "Beta LED", "Zebra Switch"]
  );
});

test("17. Multi-photo normalization merges legacy photoUrl & photoUrls[] safely", () => {
  assert.deepStrictEqual(
    db.normalizePhotos({ photoUrl: "https://a/1.jpg", photoUrls: ["https://a/2.jpg", "https://a/1.jpg"] }),
    ["https://a/2.jpg", "https://a/1.jpg"]
  );
});

test("18. Word-level alpha search ranks full-prefix -> 2nd-word match -> substring A-Z", () => {
  const items = [
    { name: "XYZ LEDLIGHT" },
    { name: "HAVELLS 9W BULB" },
    { name: "BAJAJ BULB 12W" },
    { name: "BULB HOLDER" },
    { name: "AMBULB TEST" },
  ];
  const sorted = db.sortSearchAlpha(items, "bulb", (i) => i.name);
  assert.deepStrictEqual(
    sorted.map((i) => i.name),
    ["BULB HOLDER", "BAJAJ BULB 12W", "HAVELLS 9W BULB", "AMBULB TEST", "XYZ LEDLIGHT"]
  );
});

test("19. Unified financial summary counts standalone payments so Due drops accurately", () => {
  const state = db.normalizeState({
    bills: [
      { id: "b1", date: "2026-12-30", total: 1000, paidAmount: 200, cashPaid: 200, upiPaid: 0, status: "Active" },
    ],
    payments: [
      { id: "p1", date: "2026-12-30", partyType: "customer", amount: 500, method: "UPI" },
    ],
    expenses: [{ id: "e1", date: "2026-12-30", amount: 100 }],
  });
  const fin = db.computeFinancialSummary(state, "2026-12-30", "2026-12-30");
  assert.strictEqual(fin.salesBilled, 1000);
  assert.strictEqual(fin.salesCollected, 700);
  assert.strictEqual(fin.cashCollected, 200);
  assert.strictEqual(fin.upiCollected, 500);
  assert.strictEqual(fin.receivables, 300);
  assert.strictEqual(fin.netProfitCash, 600);
});

test("20. FIFO payment allocates oldest-first across unpaid bills with ZERO double-counting", () => {
  const party = { id: "c1", name: "Akhil", phone: "9999999999" };
  const state = db.normalizeState({
    bills: [
      { id: "b2", billNo: "PE-002", date: "2026-12-20", customerId: "c1", total: 800, paidAmount: 0, balanceDue: 800, status: "Active" },
      { id: "b1", billNo: "PE-001", date: "2026-12-10", customerId: "c1", total: 500, paidAmount: 100, cashPaid: 100, balanceDue: 400, status: "Active" },
    ],
  });
  const pay = { id: "p1", date: "2026-12-30", partyType: "customer", partyId: "c1", amount: 700, method: "UPI" };
  const alloc = db.allocatePaymentToDocs(party, "customer", pay, state);
  assert.strictEqual(alloc.allocatedAmount, 700);
  assert.strictEqual(alloc.updatedDocs.length, 2);
  // Oldest bill (PE-001) paid off first (400 due -> 0 due)
  assert.strictEqual(alloc.updatedDocs[0].billNo, "PE-001");
  assert.strictEqual(alloc.updatedDocs[0].balanceDue, 0);
  assert.strictEqual(alloc.updatedDocs[0].upiPaid, 400);
  assert.strictEqual(alloc.updatedDocs[0].paymentMethod, "Split");
  // Newer bill (PE-002) gets remaining 300 (800 due -> 500 due)
  assert.strictEqual(alloc.updatedDocs[1].billNo, "PE-002");
  assert.strictEqual(alloc.updatedDocs[1].balanceDue, 500);
  assert.strictEqual(alloc.updatedDocs[1].paidAmount, 300);

  // Verify ZERO double-counting in financial summary!
  const afterState = db.normalizeState({
    bills: alloc.updatedDocs,
    payments: [{ ...pay, allocatedAmount: alloc.allocatedAmount }],
  });
  const fin = db.computeFinancialSummary(afterState, "2026-12-01", "2026-12-31");
  assert.strictEqual(fin.salesBilled, 1300);
  assert.strictEqual(fin.salesCollected, 800); // 100 initial + 700 FIFO (NOT 1500!)
  assert.strictEqual(fin.receivables, 500);
});

test("21. computePartyLedger does NOT double-count FIFO-allocated CRM payments", () => {
  const party = { id: "c1", name: "Raj", phone: "9876543210", openingBalance: 0 };
  const state = db.normalizeState({
    bills: [{ id: "b1", billNo: "PE-001", date: "2026-12-20", customerId: "c1", total: 1000, paidAmount: 500, balanceDue: 500, status: "Active" }],
    payments: [{ id: "p1", date: "2026-12-25", partyType: "customer", partyId: "c1", amount: 500, allocatedAmount: 500, allocations: [{ docId: "b1", docNo: "PE-001", amount: 500 }], method: "Cash" }],
  });
  const ledger = db.computePartyLedger(party, "customer", state);
  assert.strictEqual(ledger.totalPaid, 500); // NOT 1000!
  assert.strictEqual(ledger.balanceDue, 500); // NOT 0!
});

test("22. Deleting/cancelling a bill preserves customer payment amount as unallocated credit", () => {
  const state = db.normalizeState({
    payments: [
      { id: "p-only", amount: 500, allocatedAmount: 500, allocations: [{ docId: "b1", amount: 500 }] },
      { id: "p-shared", amount: 800, allocatedAmount: 800, allocations: [{ docId: "b1", amount: 300 }, { docId: "b2", amount: 500 }] },
    ],
  });
  const clean = db.cleanupPaymentsForDoc("b1", state);
  assert.deepStrictEqual(clean.deletedPaymentIds, []);
  assert.strictEqual(clean.updatedPayments.length, 2);
  const pOnly = clean.updatedPayments.find((p) => p.id === "p-only");
  assert.strictEqual(pOnly.amount, 500);
  assert.strictEqual(pOnly.allocatedAmount, 0);
  assert.ok(pOnly.updatedAt);
  const pShared = clean.updatedPayments.find((p) => p.id === "p-shared");
  assert.strictEqual(pShared.amount, 800);
  assert.strictEqual(pShared.allocatedAmount, 500);
  assert.ok(pShared.updatedAt);
});

test("23. GST Inclusive vs Exclusive calculates accurately (Inclusive keeps Grand Total unchanged)", () => {
  const excl = db.computeTaxSplit(1000, 18, true, "exclusive");
  assert.strictEqual(excl.taxable, 1000);
  assert.strictEqual(excl.cgst, 90);
  assert.strictEqual(excl.sgst, 90);
  assert.strictEqual(excl.total, 1180);

  const incl = db.computeTaxSplit(1180, 18, true, "inclusive");
  assert.strictEqual(incl.total, 1180);
  assert.strictEqual(incl.taxable, 1000);
  assert.strictEqual(incl.cgst, 90);
  assert.strictEqual(incl.sgst, 90);
});

test("24. Recycle Bin auto-purges entries older than 30 days", () => {
  const now = Date.parse("2026-12-30T12:00:00.000Z");
  const bin = [
    { id: "old", deletedAt: "2026-11-20T12:00:00.000Z" },
    { id: "fresh", deletedAt: "2026-12-25T12:00:00.000Z" },
  ];
  const kept = db.purgeExpiredBin(bin, now);
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(kept[0].id, "fresh");
});

test("25. Usage stats accurately count docs, sheets rows & unique Drive photos", () => {
  const st = db.normalizeState({
    bills: [{ id: "b1", photoUrl: "https://drive/1.jpg" }],
    items: [{ id: "i1", photoUrls: ["https://drive/1.jpg", "https://drive/2.jpg"] }],
  });
  const u = db.computeUsageStats(st);
  assert.strictEqual(u.totalDocs, 2);
  assert.strictEqual(u.photoCount, 2);
  assert.ok(u.localKb > 0);
});

test("26. reversePaymentFromDocs restores bill balance & edit (reverse+reallocate) has zero double-count", () => {
  const party = { id: "c1", name: "Kiran", phone: "9876543210" };
  const baseState = db.normalizeState({
    bills: [{ id: "b1", billNo: "PE-001", date: "2026-12-20", customerId: "c1", total: 1000, paidAmount: 0, cashPaid: 0, upiPaid: 0, balanceDue: 1000, paymentMethod: "Unpaid", status: "Active" }],
  });
  const pay1 = { id: "p1", date: "2026-12-30", partyType: "customer", partyId: "c1", amount: 500, method: "Cash" };
  const alloc1 = db.allocatePaymentToDocs(party, "customer", pay1, baseState);
  const savedPay1 = { ...pay1, allocatedAmount: alloc1.allocatedAmount, allocations: alloc1.allocations };
  assert.strictEqual(alloc1.updatedDocs[0].balanceDue, 500);
  assert.strictEqual(alloc1.updatedDocs[0].cashPaid, 500);

  // Reverse (Delete payment)
  const afterState = db.normalizeState({ bills: alloc1.updatedDocs, payments: [savedPay1] });
  const rev = db.reversePaymentFromDocs(savedPay1, afterState);
  assert.strictEqual(rev.updatedDocs.length, 1);
  assert.strictEqual(rev.updatedDocs[0].paidAmount, 0);
  assert.strictEqual(rev.updatedDocs[0].cashPaid, 0);
  assert.strictEqual(rev.updatedDocs[0].balanceDue, 1000);
  assert.strictEqual(rev.updatedDocs[0].paymentMethod, "Unpaid");

  // Re-allocate edited amount (₹500 -> ₹600)
  const payEdited = { ...pay1, amount: 600, method: "UPI" };
  const alloc2 = db.allocatePaymentToDocs(party, "customer", payEdited, db.normalizeState({ bills: rev.updatedDocs }));
  assert.strictEqual(alloc2.updatedDocs[0].paidAmount, 600);
  assert.strictEqual(alloc2.updatedDocs[0].upiPaid, 600);
  assert.strictEqual(alloc2.updatedDocs[0].cashPaid, 0);
  assert.strictEqual(alloc2.updatedDocs[0].balanceDue, 400);
});

test("27. Cash-drawer computeFinancialSummary counts old-bill collection in Today's Income with zero double-count", () => {
  const state = db.normalizeState({
    bills: [{
      id: "old-b1",
      billNo: "PE-001",
      date: "2026-11-15",
      total: 5000,
      paidAmount: 5000,
      cashPaid: 5000,
      upiPaid: 0,
      allocatedFromPayments: 5000,
      fifoCash: 5000,
      fifoUpi: 0,
      balanceDue: 0,
      paymentMethod: "Cash",
      status: "Active",
    }],
    payments: [{
      id: "p-today",
      date: "2026-12-30",
      partyType: "customer",
      amount: 5000,
      allocatedAmount: 5000,
      allocations: [{ docId: "old-b1", docNo: "PE-001", amount: 5000, method: "Cash" }],
      method: "Cash",
    }],
  });
  const todayFin = db.computeFinancialSummary(state, "2026-12-30", "2026-12-30");
  assert.strictEqual(todayFin.salesCollected, 5000);
  assert.strictEqual(todayFin.cashCollected, 5000);
  const allFin = db.computeFinancialSummary(state, "0000-01-01", "9999-12-31");
  assert.strictEqual(allFin.salesCollected, 5000); // NOT 10000!
});

test("28. computeFinancialSummary includes openingBalance in all-time receivables & supplierPayable", () => {
  const state = db.normalizeState({
    customers: [{ id: "c1", name: "Old Buyer", openingBalance: 2500 }],
    suppliers: [{ id: "s1", name: "Old Supplier", openingBalance: 4000 }],
    bills: [{ id: "b1", date: "2026-12-30", total: 1000, paidAmount: 200, balanceDue: 800, status: "Active" }],
    purchases: [{ id: "p1", date: "2026-12-30", total: 3000, paidAmount: 500, balanceDue: 2500, status: "Active" }],
  });
  const allFin = db.computeFinancialSummary(state, "0000-01-01", "9999-12-31");
  assert.strictEqual(allFin.receivables, 3300); // 800 + 2500
  assert.strictEqual(allFin.supplierPayable, 6500); // 2500 + 4000
});

test("29. grossSalesProfit computes (sellingPrice - purchasePrice) * qty accurately", () => {
  const state = db.normalizeState({
    items: [{ id: "i1", name: "Wire Coil", purchasePrice: 1200, price: 1500 }],
    bills: [{
      id: "b1",
      date: "2026-12-30",
      status: "Active",
      total: 4500,
      paidAmount: 4500,
      items: [{ itemId: "i1", name: "Wire Coil", qty: 3, price: 1500 }],
    }],
  });
  const fin = db.computeFinancialSummary(state, "2026-12-30", "2026-12-30");
  assert.strictEqual(fin.grossSalesProfit, 900); // (1500 - 1200) * 3
  assert.strictEqual(fin.costedLines, 1);
});

test("30. Inclusive GST keeps ₹1,000 bill exact (no ₹1,180 overcharge on Full Cash/UPI)", () => {
  const incl = db.computeTaxSplit(1000, 18, true, "inclusive");
  assert.strictEqual(incl.total, 1000);
  assert.strictEqual(Math.round((incl.taxable + incl.cgst + incl.sgst) * 100) / 100, 1000);
});

test("31. db.js guards Sheets sync against auto-retry lockout on Invalid TEAM_PIN", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../db.js"), "utf8");
  assert.ok(src.includes("let sheetsPinRejected = false;"));
  assert.ok(src.includes("if (sheetsPinRejected && !opts.force)"));
  assert.ok(src.includes("isSheetsPinRejected: () => sheetsPinRejected"));
});

test("32. mergeStates preserves 30-day Recycle Bin entries across sync merges", () => {
  const nowIso = new Date().toISOString();
  const loc = db.normalizeState({
    recycleBin: [{ id: "bin-1", col: "bills", label: "PE-001", data: { id: "b1" }, deletedAt: nowIso }],
  });
  const rem = db.normalizeState({ bills: [] });
  const merged = db.mergeStates(loc, rem);
  assert.strictEqual(merged.recycleBin.length, 1);
  assert.strictEqual(merged.recycleBin[0].id, "bin-1");
});

test("33. applyStockDeltas allows true negative stock so cancel/delete never creates phantom stock", () => {
  const items = [{ id: "i1", name: "Fan", stock: 2 }];
  const b1 = { status: "Active", items: [{ itemId: "i1", qty: 5 }] };
  const s1 = db.applyStockDeltas(items, db.computeStockDeltas(null, b1));
  assert.strictEqual(s1.items[0].stock, -3);
  const s2 = db.applyStockDeltas(s1.items, db.computeStockDeltas(b1, null));
  assert.strictEqual(s2.items[0].stock, 2);
});

test("34. localDateStr returns local YYYY-MM-DD and computeWarrantyUntil handles ISO timestamps", () => {
  const d = new Date(2026, 11, 1, 0, 15, 0); // Dec 1 00:15 local
  assert.strictEqual(db.localDateStr(d), "2026-12-01");
  assert.strictEqual(db.computeWarrantyUntil("2026-12-30T00:00:00.000Z", "1y"), "2027-12-30");
});

test("35. Code.gs includes FIFO tracking columns, Settings key lookup, and Date/formula safety", () => {
  const fs = require("fs");
  const code = fs.readFileSync(require("path").join(__dirname, "../apps-script/Code.gs"), "utf8");
  assert.ok(code.includes('"allocatedFromPayments", "fifoCash", "fifoUpi"'));
  assert.ok(code.includes("obj.id || obj.key"));
  assert.ok(code.includes("function sanitizeSheetCell("));
  assert.ok(code.includes('h === "date" && obj[h] instanceof Date'));
});

test("36. computeFinancialSummary receivables use per-bill balanceDue (overpayment never erases other customer's Udhar)", () => {
  const state = db.normalizeState({
    bills: [
      { id: "b1", date: "2026-12-30", total: 1000, paidAmount: 1500, cashPaid: 1500, balanceDue: 0, status: "Active" },
      { id: "b2", date: "2026-12-30", total: 500, paidAmount: 0, balanceDue: 500, status: "Active" },
    ],
  });
  const fin = db.computeFinancialSummary(state, "0000-01-01", "9999-12-31");
  assert.strictEqual(fin.receivables, 500);
});

test("37. computeFinancialSummary exposes bankChequeCollected bucket", () => {
  const state = db.normalizeState({
    payments: [{ id: "p1", date: "2026-12-30", partyType: "customer", amount: 750, method: "Cheque" }],
  });
  const fin = db.computeFinancialSummary(state, "2026-12-30", "2026-12-30");
  assert.strictEqual(fin.salesCollected, 750);
  assert.strictEqual(fin.bankChequeCollected, 750);
});

test("38. mergeRecords prefers richer record when updatedAt timestamps tie (never drops phone)", () => {
  const a = [{ id: "c1", name: "Raju", phone: "", updatedAt: "2026-12-30T10:00:00.000Z" }];
  const b = [{ id: "c1", name: "Raju", phone: "9495154291", address: "TVM", updatedAt: "2026-12-30T10:00:00.000Z" }];
  const res1 = db.mergeRecords(a, b, {}, {});
  assert.strictEqual(res1.records[0].phone, "9495154291");
  const res2 = db.mergeRecords(b, a, {}, {});
  assert.strictEqual(res2.records[0].phone, "9495154291");
});

test("39. reversePaymentFromDocs preserves residual Bank/Cheque method instead of turning it into Cash", () => {
  const state = db.normalizeState({
    bills: [{ id: "b1", billNo: "PE-001", date: "2026-12-30", total: 1000, paidAmount: 800, cashPaid: 0, upiPaid: 0, allocatedFromPayments: 800, balanceDue: 200, paymentMethod: "Cheque", status: "Active" }],
  });
  const pay = { id: "p1", partyType: "customer", method: "Cheque", allocations: [{ docId: "b1", amount: 300, method: "Cheque" }] };
  const rev = db.reversePaymentFromDocs(pay, state);
  assert.strictEqual(rev.updatedDocs[0].paidAmount, 500);
  assert.strictEqual(rev.updatedDocs[0].paymentMethod, "Cheque");
});

test("40. Code.gs supports header aliases, obj.phone in hasData, and plain-text phone safety", () => {
  const fs = require("fs");
  const code = fs.readFileSync(require("path").join(__dirname, "../apps-script/Code.gs"), "utf8");
  assert.ok(code.includes("HEADER_ALIASES"));
  assert.ok(code.includes("|| obj.phone"));
  assert.ok(code.includes("PHONE_FIELDS.indexOf(h) !== -1"));
  assert.ok(code.includes('h === "hidePrices"'));
});

test("41. Code.gs includes Items dual-unit headers & Expenses photo headers", () => {
  const fs = require("fs");
  const code = fs.readFileSync(require("path").join(__dirname, "../apps-script/Code.gs"), "utf8");
  assert.ok(code.includes('"subUnit", "packSize", "subPrice"'));
  assert.ok(code.includes('"photoUrl", "photoUrlsJson"'));
});

test("42. Code.gs mergeTab does not silently tombstone blank-updatedAt rows (exTs > 0 guard)", () => {
  const fs = require("fs");
  const code = fs.readFileSync(require("path").join(__dirname, "../apps-script/Code.gs"), "utf8");
  assert.ok(code.includes("if (exTs > 0 && delTs > exTs)"));
});

test("43. db.js pushes Sheet-originated records up to Firestore & uses safe _deleted fallback ts", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../db.js"), "utf8");
  assert.ok(src.includes("if (!lr || rTs > lTs)"));
  assert.ok(src.includes('"1970-01-01T00:00:01.000Z"'));
  assert.ok(src.includes('window.addEventListener("pagehide"'));
});

test("44. crm.js syncs DOM fields before draw() & guards savePartyBtn against double-save", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../crm.js"), "utf8");
  assert.ok(src.includes("syncPartyFields();"));
  assert.ok(src.includes("syncPayFields();"));
  assert.ok(src.includes("let partySaving = false;"));
});

test("45. app.js fixes boot gate freeze, refreshAll force, confirmClose reset, and dup FIFO strip", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  assert.ok(src.includes("if (unlockedSession && !needsCloudLogin && hasPin && lock.remainingSeconds <= 0)"));
  assert.ok(src.includes("DB.refreshAll({ force: true })"));
  assert.ok(src.includes("copy.allocatedFromPayments = 0; copy.fifoCash = 0; copy.fifoUpi = 0;"));
  assert.ok(src.includes("setTimeout(() => URL.revokeObjectURL(url), 1000);"));
});

test("46. db.js initFirebase includes 3s auth watchdog to prevent Checking secure session hang", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../db.js"), "utf8");
  assert.ok(src.includes("const authWatchdog = setTimeout("));
  assert.ok(src.includes("clearTimeout(authWatchdog);"));
});

test("47. app.js compact item card shows Sold badge + top Edit/Delete (no bottom -1/+1/+10 row)", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  assert.ok(src.includes("item-card-compact"));
  assert.ok(src.includes("Sold: ${soldQty}"));
  assert.ok(src.includes("item-top-actions"));
  assert.ok(!src.includes('data-stock-adj="${esc(it.id)}" data-delta="-1"'));
});

test("48. Code.gs moves deleted rows to 30-day RecycleBin tab & deletes them bottom-up", () => {
  const fs = require("fs");
  const code = fs.readFileSync(require("path").join(__dirname, "../apps-script/Code.gs"), "utf8");
  assert.ok(code.includes("RecycleBin: {"));
  assert.ok(code.includes("function moveRowToRecycleBin("));
  assert.ok(code.includes("function readAndPurgeRecycleBin("));
  assert.ok(code.includes("sheet.deleteRow(r)"));
});

test("49. app.js onAuthChange always calls showGate() while #gateOverlay is visible", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  assert.ok(src.includes('if (!unlockedSession || (overlay && !overlay.classList.contains("hidden")))'));
});

test("50. app.js migrates HSN to item.hsn everywhere with sku backward compatibility", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  assert.ok(src.includes('<input id="itHsn"'));
  assert.ok(src.includes('hsn: it.hsn || it.sku || ""'));
  assert.ok(src.includes('hsn: created.hsn || created.sku || ""'));
  assert.ok(src.includes("showHsn = Boolean(s.showHsnOnBills !== false && !hidePrices && (showGst || isPurchase))"));
});

test("51. app.js adds auto-saving display toggles incl. showMrpOnItems (default OFF), Round Off & Customer Sign", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  assert.ok(src.includes("showMrpOnItems:"));
  assert.ok(src.includes("showMrpOnBills:"));
  assert.ok(src.includes("showDiscountOnBills:"));
  assert.ok(src.includes("showHsnOnBills:"));
  assert.ok(src.includes("showWarrantyField:"));
  assert.ok(src.includes("enableRoundOff:"));
  assert.ok(src.includes("showQrOnPrint:"));
  assert.ok(src.includes("showCustomerSign:"));
  assert.ok(src.includes("showGstinOnBills:"));
  assert.ok(src.includes("warnOutOfStock:"));
});

test("52. app.js adds Purchase Bill View modal & quick Camera/Gallery multi-photo auto-save upload", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  assert.ok(src.includes("function openPurchaseViewModal(pur)"));
  assert.ok(src.includes("function quickUploadPurchasePhotos(pur, onDone)"));
  assert.ok(src.includes("data-view-pur="));
  assert.ok(src.includes("data-photo-pur="));
  assert.ok(src.includes('id="quickPurCam"'));
  assert.ok(src.includes('id="quickPurGal"'));
});

test("53. v29 classic A4 GST Tax Invoice has no War. column, inline warranty & disables accidental text selection", () => {
  const fs = require("fs");
  const app = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  const css = fs.readFileSync(require("path").join(__dirname, "../styles.css"), "utf8");
  assert.ok(app.includes("ORIGINAL FOR RECIPIENT"));
  assert.ok(app.includes("gsti-tax-table"));
  assert.ok(app.includes("gsti-war-inline"));
  assert.ok(!app.includes(">War.</th>"));
  assert.ok(app.includes("Authorized Signatory"));
  assert.ok(css.includes("user-select: none;"));
  assert.ok(css.includes("#printArea,"));
});

test("54. DB.filterDelta returns full set when sinceMs=0 and only newer records/tombstones otherwise", () => {
  const recs = [
    { id: "old", updatedAt: "2027-01-01T00:00:00.000Z" },
    { id: "new", updatedAt: "2027-01-02T10:00:00.000Z" },
  ];
  const dels = {
    dOld: { deletedAt: "2027-01-01T00:00:00.000Z" },
    dNew: { deletedAt: "2027-01-02T10:05:00.000Z" },
  };
  const full = db.filterDelta(recs, dels, 0);
  assert.strictEqual(full.records.length, 2);
  assert.strictEqual(Object.keys(full.deletedIds).length, 2);
  const since = Date.parse("2027-01-02T09:00:00.000Z");
  const delta = db.filterDelta(recs, dels, since);
  assert.deepStrictEqual(delta.records.map((r) => r.id), ["new"]);
  assert.deepStrictEqual(Object.keys(delta.deletedIds), ["dNew"]);
});

test("55. v31 adds IndexedDB offline cache, Smart Delta Sync cursors, Code.gs syncDelta & Full Sync UI", () => {
  const fs = require("fs");
  const dbSrc = fs.readFileSync(require("path").join(__dirname, "../db.js"), "utf8");
  const appSrc = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  const gsSrc = fs.readFileSync(require("path").join(__dirname, "../apps-script/Code.gs"), "utf8");
  assert.ok(dbSrc.includes("popy_electricals_idb"));
  assert.ok(dbSrc.includes("lastFirestoreSyncAt"));
  assert.ok(dbSrc.includes("lastSheetsSyncAt"));
  assert.ok(dbSrc.includes('action: useDelta ? "syncDelta" : "syncAll"'));
  assert.ok(gsSrc.includes('action === "syncDelta"'));
  assert.ok(gsSrc.includes("deltaSupported: true"));
  assert.ok(appSrc.includes('id="shFullSyncBtn"'));
});

test("56. item.hsn preserves through normalize, merge, CSV, Code.gs, and Estimates kill GST", () => {
  const fs = require("fs");
  const norm = db.normalizeItemRecord({ id: "item-t1", name: "ROYAL KING TESTER", hsn: "82054000", sku: "", price: 35, updatedAt: "2027-01-02T10:00:00.000Z" });
  assert.strictEqual(norm.hsn, "82054000");
  assert.strictEqual(norm.sku, "");
  const legacy = db.normalizeItemRecord({ id: "item-t2", name: "WIRE", sku: "8544", price: 1200, updatedAt: "2027-01-02T10:00:00.000Z" });
  assert.strictEqual(legacy.hsn, "8544");
  const inrSku = db.normalizeItemRecord({ id: "item-t3", name: "MIXI", sku: "INR 6600.00", price: 0 });
  assert.strictEqual(inrSku.price, 6600);
  assert.strictEqual(inrSku.sku, "");
  assert.strictEqual(inrSku.hsn, "");
  const merged = db.mergeRecords([norm], [{ id: "item-t1", name: "ROYAL KING TESTER", hsn: "82054000", sku: "", price: 30, updatedAt: "2027-01-01T00:00:00.000Z" }], {}, {});
  assert.strictEqual(merged.records[0].hsn, "82054000");
  const app = fs.readFileSync(require("path").join(__dirname, "../app.js"), "utf8");
  const gs = fs.readFileSync(require("path").join(__dirname, "../apps-script/Code.gs"), "utf8");
  assert.ok(app.includes("if (!isEstimate && !hidePrices && doc.taxEnabled)"));
  assert.ok(app.includes("const showGst = Boolean(!isEstimate && doc.taxEnabled && !hidePrices);"));
  assert.ok(app.includes("l.costPrice ?? l.price ?? 0"));
  assert.ok(app.includes("l.sellingPrice ?? l.sellPrice ?? 0"));
  assert.ok(gs.includes('"sku", "hsn", "category"'));
});

console.log(`\nALL ${passed} TESTS PASSED.`);
