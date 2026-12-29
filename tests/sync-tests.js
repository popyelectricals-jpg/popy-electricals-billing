/**
 * Automated Verification Suite for POPY ELECTRICALS Sync & Stock Logic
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

// 1. Empty remote preserves local
test("1. Empty remote snapshot preserves all local records", () => {
  const local = [
    { id: "b1", billNo: "PE-001", total: 500, updatedAt: "2026-12-29T10:00:00.000Z" },
    { id: "b2", billNo: "PE-002", total: 950, updatedAt: "2026-12-29T10:05:00.000Z" },
  ];
  const res = db.mergeRecords(local, [], {}, {});
  assert.strictEqual(res.records.length, 2);
  assert.ok(res.records.find((r) => r.id === "b1"));
  assert.ok(res.records.find((r) => r.id === "b2"));
});

// 2. Newest updatedAt wins
test("2. Newest updatedAt timestamp wins on conflict", () => {
  const local = [{ id: "b1", total: 500, customerName: "Old Name", updatedAt: "2026-12-29T10:00:00.000Z" }];
  const remote = [{ id: "b1", total: 750, customerName: "New Name", updatedAt: "2026-12-29T10:10:00.000Z" }];
  const res = db.mergeRecords(local, remote, {}, {});
  assert.strictEqual(res.records.length, 1);
  assert.strictEqual(res.records[0].total, 750);
  assert.strictEqual(res.records[0].customerName, "New Name");

  // Also test reverse (local newer than stale remote)
  const res2 = db.mergeRecords(remote, local, {}, {});
  assert.strictEqual(res2.records[0].total, 750);
  assert.strictEqual(res2.records[0].customerName, "New Name");
});

// 3. Delete tombstones stop resurrection ("zombie records")
test("3. Delete tombstones prevent stale cached records from resurrecting", () => {
  const stalePhoneRecord = [{ id: "b9", billNo: "PE-009", total: 1200, updatedAt: "2026-12-29T09:00:00.000Z" }];
  const localDeleted = { b9: { deletedAt: "2026-12-29T10:00:00.000Z" } };
  const res = db.mergeRecords([], stalePhoneRecord, localDeleted, {});
  assert.strictEqual(res.records.length, 0);
  assert.ok(res.deletedIds.b9);
});

// 4. Newer restore overrides tombstone
test("4. Newer JSON restore (updatedAt > deletedAt) overrides delete tombstone", () => {
  const deleted = { b9: { deletedAt: "2026-12-29T10:00:00.000Z" } };
  const restored = [{ id: "b9", billNo: "PE-009", total: 1200, updatedAt: "2026-12-29T11:00:00.000Z" }];
  const res = db.mergeRecords([], restored, deleted, {});
  assert.strictEqual(res.records.length, 1);
  assert.strictEqual(res.records[0].id, "b9");
  assert.strictEqual(res.deletedIds.b9, undefined);
});

// 5. Cross-phone merge loses zero records
test("5. Cross-phone merge preserves unique records from both phones", () => {
  const phoneA = db.normalizeState({
    bills: [{ id: "a1", billNo: "PE-001", total: 400, updatedAt: "2026-12-29T10:00:00.000Z" }],
    items: [{ id: "i1", name: "LED Bulb 9W", stock: 50, updatedAt: "2026-12-29T10:00:00.000Z" }],
    expenses: [{ id: "e1", title: "Tea", amount: 60, updatedAt: "2026-12-29T10:00:00.000Z" }],
    settings: { upiId: "popy@okaxis", updatedAt: "2026-12-29T10:05:00.000Z" },
  });
  const phoneB = db.normalizeState({
    bills: [{ id: "b1", billNo: "PE-002", total: 850, updatedAt: "2026-12-29T10:02:00.000Z" }],
    estimates: [{ id: "est1", estimateNo: "EST-001", total: 3000, updatedAt: "2026-12-29T10:03:00.000Z" }],
    items: [{ id: "i2", name: "MCB 16A", stock: 20, updatedAt: "2026-12-29T10:01:00.000Z" }],
    settings: { upiId: "", updatedAt: "2026-12-29T09:00:00.000Z" },
  });
  const merged = db.mergeStates(phoneA, phoneB);
  assert.strictEqual(merged.bills.length, 2);
  assert.strictEqual(merged.estimates.length, 1);
  assert.strictEqual(merged.items.length, 2);
  assert.strictEqual(merged.expenses.length, 1);
  assert.strictEqual(merged.settings.upiId, "popy@okaxis");
});

// 6. Stock deduction, edit delta, and cancel/delete restoration
test("6. Stock auto-deducts on bill create, adjusts delta on edit, restores on cancel", () => {
  const catalog = [{ id: "bulb", name: "LED 9W", stock: 50 }];
  const bill1 = { status: "Active", items: [{ itemId: "bulb", qty: 5 }] };
  const afterCreate = db.applyStockDeltas(catalog, db.computeStockDeltas(null, bill1));
  assert.strictEqual(afterCreate.items[0].stock, 45);

  // Edit bill qty from 5 -> 8 (should deduct 3 more -> 42)
  const bill2 = { status: "Active", items: [{ itemId: "bulb", qty: 8 }] };
  const afterEdit = db.applyStockDeltas(afterCreate.items, db.computeStockDeltas(bill1, bill2));
  assert.strictEqual(afterEdit.items[0].stock, 42);

  // Cancel bill (should restore 8 -> 50)
  const billCancelled = { ...bill2, status: "Cancelled" };
  const afterCancel = db.applyStockDeltas(afterEdit.items, db.computeStockDeltas(bill2, billCancelled));
  assert.strictEqual(afterCancel.items[0].stock, 50);
});

console.log(`\nALL ${passed} TESTS PASSED.`);
