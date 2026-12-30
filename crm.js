/**
 * POPY ELECTRICALS — v6 Suppliers & Buyers (Customers) CRM,
 * Running Payment Ledger, Cheque/Bill Proof Photos,
 * 3x HD Payment Receipt PNG & 3x HD Party Statement PNG.
 */
(function () {
  "use strict";

  const DB = window.POPY_DB;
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
  const todayStr = () => (DB && DB.localDateStr ? DB.localDateStr() : new Date().toISOString().slice(0, 10));
  const drawRoundRect = (ctx, x, y, w, h, r) => {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, rad); return; }
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  };
  const genId = (prefix) => prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);

  function loadLogo() {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = "logo.png";
    });
  }

  function normWaPhone(raw) {
    const d = String(raw || "").replace(/\D/g, "").replace(/^0+/, "");
    if (d.length < 10) return "";
    return d.length === 10 ? "91" + d : d;
  }

  function openPartyEditor(partyType, existing, ctx) {
    const isSup = partyType === "supplier";
    const col = isSup ? "suppliers" : "customers";
    const party = existing
      ? { ...existing }
      : {
          id: genId(isSup ? "sup" : "cust"),
          name: "",
          phone: "",
          gstin: "",
          address: "",
          [isSup ? "category" : "type"]: isSup ? "Wholesale" : "Retail",
          openingBalance: 0,
          creditLimit: 0,
          photoUrl: "",
          note: "",
        };

    const draw = () => {
      ctx.openModal(
        `${existing ? "Edit" : "Add"} ${isSup ? "Supplier" : "Buyer / Customer"}`,
        `
          <div class="photo-bar" style="flex-direction:column;align-items:stretch">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <div style="font-size:12px;font-weight:700">${isSup ? "Supplier Photos" : "Buyer Photos"} (Google Drive)</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">🖼 Gallery<input id="pPhotoInput" type="file" accept="image/*" multiple hidden/></label>
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">📷 Camera<input id="pCamInput" type="file" accept="image/*" capture="environment" hidden/></label>
              </div>
            </div>
            <div class="photo-strip">
              ${DB.normalizePhotos(party).map((u, idx) => `<div class="photo-chip"><img src="${esc(u)}" data-p-zoom="${esc(u)}" alt="Photo"/><button class="photo-rm" data-p-rm-photo="${idx}" type="button">✕</button></div>`).join("")}
            </div>
          </div>
          <div class="field"><label>${isSup ? "Supplier Name" : "Customer Name"} *</label><input id="pName" class="input" placeholder="e.g. Rajesh Electricals" value="${esc(party.name)}"/></div>
          <div class="row-2">
            <div class="field"><label>Phone</label><input id="pPhone" class="input" type="tel" value="${esc(party.phone)}"/></div>
            <div class="field"><label>${isSup ? "Category / Brands" : "Customer Type"}</label>
              ${isSup
                ? `<input id="pMeta" class="input" value="${esc(party.category || "Wholesale")}"/>`
                : `<select id="pMeta" class="select">
                     <option value="Retail" ${party.type === "Retail" ? "selected" : ""}>Retail</option>
                     <option value="Electrician" ${party.type === "Electrician" ? "selected" : ""}>Electrician</option>
                     <option value="Contractor" ${party.type === "Contractor" ? "selected" : ""}>Contractor</option>
                     <option value="Wholesale" ${party.type === "Wholesale" ? "selected" : ""}>Wholesale</option>
                   </select>`}
            </div>
          </div>
          <div class="field"><label>GSTIN (optional)</label><input id="pGstin" class="input" placeholder="e.g. 32ABCDE1234F1Z5" value="${esc(party.gstin || "")}"/></div>
          <div class="field"><label>Address</label><input id="pAddr" class="input" value="${esc(party.address || "")}"/></div>
          <div class="row-2">
            <div class="field"><label>Opening Balance (₹)</label><input id="pOpen" class="input" type="number" step="any" value="${party.openingBalance || 0}"/></div>
            <div class="field"><label>Credit Limit (₹)</label><input id="pLimit" class="input" type="number" step="any" value="${party.creditLimit || 0}"/></div>
          </div>
          <div class="field"><label>Notes (additional details)</label><textarea id="pNote" class="textarea" placeholder="Payment terms, contact person, etc.">${esc(party.note || "")}</textarea></div>
          <button id="savePartyBtn" class="btn btn-primary" style="width:100%" type="button">Save ${isSup ? "Supplier" : "Buyer"}</button>
          ${existing ? `<button id="deletePartyBtn" class="btn btn-danger btn-sm" style="width:100%;margin-top:8px" type="button">Delete ${isSup ? "Supplier" : "Buyer"} (only if zero bills)</button>` : ""}
        `
      );

      const syncPartyFields = () => {
        const n = document.getElementById("pName");
        if (!n) return;
        party.name = n.value.trim();
        party.phone = document.getElementById("pPhone").value.trim();
        party[isSup ? "category" : "type"] = document.getElementById("pMeta").value.trim() || (isSup ? "Wholesale" : "Retail");
        party.gstin = document.getElementById("pGstin").value.trim().toUpperCase();
        party.address = document.getElementById("pAddr").value.trim();
        party.openingBalance = Number(document.getElementById("pOpen").value || 0);
        party.creditLimit = Number(document.getElementById("pLimit").value || 0);
        party.note = document.getElementById("pNote").value.trim();
      };

      const uploadPartyFiles = async (fileList) => {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        syncPartyFields();
        party.photoUrls = DB.normalizePhotos(party);
        for (const file of files) {
          ctx.showToast(`Uploading ${file.name}…`);
          const res = await DB.uploadPhoto(file, isSup ? "Suppliers" : "Customers", `${party.id}-${Date.now()}.jpg`);
          if (res.ok) {
            party.photoUrls.push(res.photoUrl);
            party.photoUrl = party.photoUrls[0];
          } else ctx.showToast(res.error || "Upload failed");
        }
        if (document.getElementById("pName")) {
          syncPartyFields();
          draw();
        }
      };
      document.getElementById("pPhotoInput").addEventListener("change", (e) => uploadPartyFiles(e.target.files));
      document.getElementById("pCamInput").addEventListener("change", (e) => uploadPartyFiles(e.target.files));
      document.querySelectorAll("[data-p-rm-photo]").forEach((btn) => btn.addEventListener("click", () => {
        syncPartyFields();
        party.photoUrls = DB.normalizePhotos(party);
        party.photoUrls.splice(Number(btn.dataset.pRmPhoto), 1);
        party.photoUrl = party.photoUrls[0] || "";
        draw();
      }));
      document.querySelectorAll("[data-p-zoom]").forEach((img) => img.addEventListener("click", () => ctx.openPhotoZoom(img.dataset.pZoom, party.name)));

      const delBtn = document.getElementById("deletePartyBtn");
      if (delBtn && existing) {
        delBtn.addEventListener("click", () => {
          const led = DB.computePartyLedger(existing, partyType, DB.getState());
          if (led.docCount > 0 || led.paymentCount > 0 || Number(existing.openingBalance || 0) > 0) {
            return ctx.showToast(`Cannot delete — ${led.docCount} bill(s) & ${led.paymentCount} payment(s) linked.`);
          }
          if (!confirm(`Delete ${existing.name}? It will move to the 30-day Recycle Bin.`)) return;
          DB.deleteRecord(col, existing.id, `Deleted ${partyType} ${existing.name}`);
          ctx.closeModal();
          if (ctx.refresh) ctx.refresh();
          ctx.showToast(`${existing.name} moved to Recycle Bin.`);
        });
      }

      let partySaving = false;
      document.getElementById("savePartyBtn").addEventListener("click", () => {
        if (partySaving) return;
        syncPartyFields();
        if (!party.name) return ctx.showToast("Name is required.");
        partySaving = true;
        document.getElementById("savePartyBtn").disabled = true;
        const rec = { ...party };
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        DB.upsertRecord(col, rec, `${existing ? "Updated" : "Added"} ${partyType} ${rec.name}`);
        ctx.closeModal();
        if (ctx.refresh) ctx.refresh();
        ctx.showToast(`${isSup ? "Supplier" : "Buyer"} saved!`);
        if (ctx.onSaved) ctx.onSaved(rec);
      });
    };

    draw();
  }

  function openPaymentReceiptPng(payment, party, balanceAfter, ctx) {
    const s = DB.getState().settings || {};
    loadLogo().then((logoImg) => {
      const scale = 3;
      const width = 420;
      const height = 430 + (payment.note ? 34 : 0);
      const canvas = document.createElement("canvas");
      canvas.width = width * scale;
      canvas.height = height * scale;
      const c = canvas.getContext("2d");
      c.scale(scale, scale);

      c.fillStyle = "#ffffff"; c.fillRect(0, 0, width, height);
      c.fillStyle = "#08305a"; c.fillRect(16, 88, width - 32, 2);
      c.fillStyle = "#f2650d"; c.fillRect(16, 88, 58, 2.5);

      if (logoImg) c.drawImage(logoImg, 16, 15, 58, 58);
      const tx = logoImg ? 86 : 18;
      c.textAlign = "left"; c.fillStyle = "#08305a";
      c.font = "800 18px system-ui, sans-serif"; c.fillText(s.businessName || "POPY ELECTRICALS", tx, 38);
      c.font = "500 11px system-ui, sans-serif"; c.fillStyle = "#475569";
      c.fillText("Ph: " + (s.phones || []).join(" / "), tx, 55);
      c.fillStyle = "#f2650d"; c.font = "700 10.5px system-ui, sans-serif";
      c.fillText("PAYMENT RECEIPT", tx, 72);

      let y = 128;
      c.fillStyle = "#0f172a"; c.font = "700 13px system-ui, sans-serif";
      c.fillText(`${payment.partyType === "supplier" ? "Paid To" : "Received From"}: ${party.name || payment.partyName}`, 20, y);
      y += 20;
      c.fillStyle = "#475569"; c.font = "500 12px system-ui, sans-serif";
      c.fillText(`Date: ${payment.date}   ·   Mode: ${payment.method}`, 20, y);
      if (payment.reference) { y += 18; c.fillText(`Ref / Cheque #: ${payment.reference}`, 20, y); }

      y += 28;
      c.fillStyle = "#dcfce7"; drawRoundRect(c, 18, y, width - 36, 56, 10); c.fill();
      c.fillStyle = "#166534"; c.font = "700 11px system-ui, sans-serif"; c.textAlign = "center";
      c.fillText("AMOUNT " + (payment.partyType === "supplier" ? "PAID" : "RECEIVED"), width / 2, y + 18);
      c.font = "800 24px system-ui, sans-serif";
      c.fillText(fmtMoney(payment.amount), width / 2, y + 44);
      y += 76;

      c.textAlign = "left"; c.fillStyle = "#475569"; c.font = "italic 600 10.5px system-ui, sans-serif";
      c.fillText(DB.numberToIndianWords(payment.amount).slice(0, 62), 20, y);
      y += 24;

      c.strokeStyle = "#cbd5e1"; c.beginPath(); c.moveTo(20, y); c.lineTo(width - 20, y); c.stroke();
      y += 22;
      c.fillStyle = "#08305a"; c.font = "800 14px system-ui, sans-serif";
      c.fillText("Remaining Balance", 20, y);
      c.textAlign = "right";
      c.fillStyle = balanceAfter > 0 ? "#c2410c" : "#15803d";
      c.fillText(fmtMoney(balanceAfter), width - 20, y);

      if (payment.note) {
        y += 28; c.textAlign = "center"; c.fillStyle = "#475569"; c.font = "500 11px system-ui, sans-serif";
        c.fillText(String(payment.note).slice(0, 56), width / 2, y);
      }

      c.fillStyle = "#f2650d"; c.fillRect(0, height - 28, width, 28);
      c.fillStyle = "#fff"; c.textAlign = "center"; c.font = "700 10.5px system-ui, sans-serif";
      c.fillText("Thank you! — " + (s.businessName || "POPY ELECTRICALS"), width / 2, height - 10);

      const dataUrl = canvas.toDataURL("image/png");
      ctx.openModal(
        `Payment Receipt — ${party.name}`,
        `<img src="${dataUrl}" alt="Receipt" style="width:100%;max-width:340px;display:block;margin:0 auto 12px;border-radius:10px;border:1px solid var(--border)"/>
         <div class="row-2">
           <button id="prDlBtn" class="btn btn-secondary" type="button">Download PNG</button>
           <button id="prShareBtn" class="btn btn-ok" type="button">Share WhatsApp</button>
         </div>`
      );
      document.getElementById("prDlBtn").addEventListener("click", () => {
        const a = document.createElement("a"); a.href = dataUrl; a.download = `receipt-${payment.date}.png`; a.click();
      });
      document.getElementById("prShareBtn").addEventListener("click", async () => {
        try {
          const blob = await (await fetch(dataUrl)).blob();
          const file = new File([blob], `receipt-${payment.date}.png`, { type: "image/png" });
          if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
          else { const a = document.createElement("a"); a.href = dataUrl; a.download = `receipt-${payment.date}.png`; a.click(); }
        } catch (e) {
          ctx.showToast("Downloaded receipt PNG — attach it in WhatsApp.");
          const a = document.createElement("a"); a.href = dataUrl; a.download = `receipt-${payment.date}.png`; a.click();
        }
      });
    });
  }

  function openRecordPaymentModal(party, partyType, ctx, existingPayment) {
    const ledger = DB.computePartyLedger(party, partyType, DB.getState());
    const pay = existingPayment
      ? { ...existingPayment }
      : {
          id: genId("pay"),
          date: todayStr(),
          partyType,
          partyId: party.id,
          partyName: party.name,
          amount: Math.max(0, ledger.balanceDue),
          method: "Cash",
          reference: "",
          photoUrl: "",
          note: "",
        };

    const draw = () => {
      ctx.openModal(
        `Record Payment — ${party.name}`,
        `
          <div class="card" style="background:var(--bg);margin-bottom:10px">
            <div class="muted">Current Balance ${partyType === "supplier" ? "to Pay" : "Due"}</div>
            <div style="font-size:22px;font-weight:800;color:var(--warn)">${fmtMoney(ledger.balanceDue)}</div>
          </div>
          <div class="photo-bar" style="flex-direction:column;align-items:stretch">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <div style="font-size:12px;font-weight:700">Cheque / Payment Proof Photo (Drive)</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">🖼 Gallery<input id="payPhotoInput" type="file" accept="image/*" multiple hidden/></label>
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">📷 Camera<input id="payCamInput" type="file" accept="image/*" capture="environment" hidden/></label>
              </div>
            </div>
            <div class="photo-strip">
              ${DB.normalizePhotos(pay).map((u, idx) => `<div class="photo-chip"><img src="${esc(u)}" data-pay-zoom="${esc(u)}" alt="Proof"/><button class="photo-rm" data-pay-rm-photo="${idx}" type="button">✕</button></div>`).join("")}
            </div>
          </div>
          <div class="row-2">
            <div class="field"><label>Date</label><input id="payDate" class="input" type="date" value="${esc(pay.date)}"/></div>
            <div class="field"><label>Amount (₹)</label><input id="payAmt" class="input" type="number" step="any" value="${pay.amount}"/></div>
          </div>
          <div class="row-2">
            <div class="field"><label>Method</label><select id="payMethod" class="select">
              <option value="Cash" ${pay.method === "Cash" ? "selected" : ""}>Cash</option>
              <option value="UPI" ${pay.method === "UPI" ? "selected" : ""}>UPI</option>
              <option value="Bank" ${pay.method === "Bank" ? "selected" : ""}>Bank Transfer</option>
              <option value="Cheque" ${pay.method === "Cheque" ? "selected" : ""}>Cheque</option>
            </select></div>
            <div class="field"><label>Ref / Cheque #</label><input id="payRef" class="input" value="${esc(pay.reference)}"/></div>
          </div>
          <div class="field"><label>Notes</label><textarea id="payNote" class="textarea" placeholder="Cheque bank, partial payment note, etc.">${esc(pay.note)}</textarea></div>
          <button id="savePayBtn" class="btn btn-primary" style="width:100%" type="button">Save Payment & Update Ledger</button>
        `
      );

      const syncPayFields = () => {
        const d = document.getElementById("payDate");
        if (!d) return;
        pay.date = d.value || todayStr();
        pay.amount = Number(document.getElementById("payAmt").value || 0);
        pay.method = document.getElementById("payMethod").value;
        pay.reference = document.getElementById("payRef").value.trim();
        pay.note = document.getElementById("payNote").value.trim();
      };

      const uploadPayFiles = async (fileList) => {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        syncPayFields();
        pay.photoUrls = DB.normalizePhotos(pay);
        for (const file of files) {
          ctx.showToast(`Uploading ${file.name}…`);
          const res = await DB.uploadPhoto(file, "Payments", `${pay.id}-${Date.now()}.jpg`);
          if (res.ok) {
            pay.photoUrls.push(res.photoUrl);
            pay.photoUrl = pay.photoUrls[0];
          } else ctx.showToast(res.error || "Upload failed");
        }
        if (document.getElementById("payDate")) {
          syncPayFields();
          draw();
        }
      };
      document.getElementById("payPhotoInput").addEventListener("change", (e) => uploadPayFiles(e.target.files));
      document.getElementById("payCamInput").addEventListener("change", (e) => uploadPayFiles(e.target.files));
      document.querySelectorAll("[data-pay-rm-photo]").forEach((btn) => btn.addEventListener("click", () => {
        syncPayFields();
        pay.photoUrls = DB.normalizePhotos(pay);
        pay.photoUrls.splice(Number(btn.dataset.payRmPhoto), 1);
        pay.photoUrl = pay.photoUrls[0] || "";
        draw();
      }));
      document.querySelectorAll("[data-pay-zoom]").forEach((img) => img.addEventListener("click", () => ctx.openPhotoZoom(img.dataset.payZoom, party.name)));

      let paySaving = false;
      document.getElementById("savePayBtn").addEventListener("click", () => {
        if (paySaving) return;
        const amt = Math.round(Number(document.getElementById("payAmt").value || 0) * 100) / 100;
        if (!Number.isFinite(amt) || amt < 0.01) return ctx.showToast("Enter payment amount ≥ ₹0.01.");
        paySaving = true;
        document.getElementById("savePayBtn").disabled = true;
        const basePay = {
          ...pay,
          date: document.getElementById("payDate").value || todayStr(),
          amount: amt,
          method: document.getElementById("payMethod").value,
          reference: document.getElementById("payRef").value.trim(),
          note: document.getElementById("payNote").value.trim(),
        };
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();

        // If editing an existing payment, reverse its old allocations FIRST so we never double-count!
        const liveState = DB.getState();
        const rev = existingPayment
          ? DB.reversePaymentFromDocs(existingPayment, liveState)
          : { col: partyType === "supplier" ? "purchases" : "bills", updatedDocs: [] };
        const tempDocs = (liveState[rev.col] || []).map((d) => {
          const hit = rev.updatedDocs.find((u) => u.id === d.id);
          return hit || d;
        });
        const tempState = { ...liveState, [rev.col]: tempDocs };

        // FIFO: allocate oldest-first across unpaid Bills (or Purchases) with zero double-counting!
        const alloc = DB.allocatePaymentToDocs(party, partyType, basePay, tempState);
        const saved = {
          ...basePay,
          allocatedAmount: alloc.allocatedAmount,
          allocations: alloc.allocations,
        };
        const mergedDocsMap = new Map();
        rev.updatedDocs.forEach((d) => mergedDocsMap.set(d.id, d));
        alloc.updatedDocs.forEach((d) => mergedDocsMap.set(d.id, d));
        const finalDocs = Array.from(mergedDocsMap.values());

        DB.upsertRecord("payments", saved, `${existingPayment ? "Edited" : partyType === "supplier" ? "Paid" : "Received"} ${fmtMoney(amt)} — ${party.name} (${saved.method})${alloc.allocations.length ? ` → ${alloc.allocations.length} bill(s)` : ""}`);
        if (finalDocs.length) {
          DB.batchUpsertRecords(alloc.col, finalDocs, `${existingPayment ? "Re-applied" : "Applied"} FIFO payment to ${alloc.allocations.map((a) => a.docNo).join(", ") || "docs"}`);
        }
        if (ctx.refresh) ctx.refresh();
        const s = DB.getState().settings || {};
        const nextLedger = DB.computePartyLedger(party, partyType, DB.getState());
        ctx.showToast(alloc.allocations.length ? `Payment applied to ${alloc.allocations.length} bill(s) (oldest first)!` : "Payment saved to ledger & synced!");
        if (s.enablePaymentReceipt !== false) openPaymentReceiptPng(saved, party, nextLedger.balanceDue, ctx);
        else ctx.closeModal();
      });
    };
    draw();
  }

  function openStatementPngModal(party, partyType, ledger, ctx) {
    const s = DB.getState().settings || {};
    loadLogo().then((logoImg) => {
      const scale = ledger.timeline.length > 40 ? 2 : 3;
      const width = 480;
      const truncated = ledger.timeline.length > 24;
      const rows = truncated ? ledger.timeline.slice(-24) : ledger.timeline;
      const height = 250 + rows.length * 34 + (truncated ? 24 : 0) + 60;
      const canvas = document.createElement("canvas");
      canvas.width = width * scale;
      canvas.height = height * scale;
      const c = canvas.getContext("2d");
      c.scale(scale, scale);

      c.fillStyle = "#fff"; c.fillRect(0, 0, width, height);
      c.fillStyle = "#08305a"; c.fillRect(16, 86, width - 32, 2);
      c.fillStyle = "#f2650d"; c.fillRect(16, 86, 56, 2.5);
      if (logoImg) c.drawImage(logoImg, 16, 15, 56, 56);
      const tx = logoImg ? 84 : 16;
      c.textAlign = "left"; c.fillStyle = "#08305a"; c.font = "800 17px system-ui, sans-serif";
      c.fillText(s.businessName || "POPY ELECTRICALS", tx, 36);
      c.fillStyle = "#475569"; c.font = "500 11px system-ui, sans-serif";
      c.fillText("ACCOUNT STATEMENT — " + party.name, tx, 54);
      c.fillText(`Date: ${todayStr()} · Ph: ${(s.phones || []).join(" / ")}`, tx, 70);

      let y = 114;
      c.fillStyle = "#f1f5f9"; c.fillRect(14, y - 14, width - 28, 36);
      c.fillStyle = "#0f172a"; c.font = "700 11px system-ui, sans-serif";
      c.fillText(`Total Billed: ${fmtMoney(ledger.totalBilled)}`, 22, y + 8);
      c.textAlign = "center"; c.fillText(`Paid: ${fmtMoney(ledger.totalPaid)}`, width / 2, y + 8);
      c.textAlign = "right"; c.fillStyle = ledger.balanceDue > 0 ? "#c2410c" : "#15803d";
      c.fillText(`Due: ${fmtMoney(ledger.balanceDue)}`, width - 22, y + 8);

      y += 40;
      c.fillStyle = "#08305a"; c.fillRect(14, y - 14, width - 28, 22);
      c.fillStyle = "#fff"; c.font = "700 10px system-ui, sans-serif";
      c.textAlign = "left"; c.fillText("DATE / PARTICULARS", 20, y + 1);
      c.textAlign = "right"; c.fillText("AMT", width - 110, y + 1);
      c.fillText("BAL", width - 20, y + 1);
      y += 18;
      if (truncated) {
        c.fillStyle = "#64748b"; c.font = "italic 600 9.5px system-ui, sans-serif";
        c.textAlign = "left"; c.fillText(`Showing last 24 of ${ledger.timeline.length} entries (totals above are all-time)`, 20, y + 4);
        y += 20;
      }

      rows.forEach((ev, idx) => {
        if (idx % 2 === 1) { c.fillStyle = "#f8fafc"; c.fillRect(14, y - 8, width - 28, 32); }
        c.textAlign = "left"; c.fillStyle = "#0f172a"; c.font = "700 10.5px system-ui, sans-serif";
        c.fillText(String(ev.title || "").slice(0, 32), 20, y + 4);
        c.fillStyle = "#64748b"; c.font = "500 9.5px system-ui, sans-serif";
        c.fillText(ev.date === "0000-00-00" ? "Opening" : ev.date, 20, y + 17);
        c.textAlign = "right"; c.font = "700 10.5px system-ui, sans-serif";
        c.fillStyle = ev.debit > 0 ? "#0f172a" : "#15803d";
        c.fillText(ev.debit > 0 ? "+" + fmtMoney(ev.debit) : "-" + fmtMoney(ev.credit), width - 110, y + 10);
        c.fillStyle = "#08305a"; c.fillText(fmtMoney(ev.runningBalance), width - 20, y + 10);
        y += 32;
      });

      c.fillStyle = "#f2650d"; c.fillRect(0, height - 26, width, 26);
      c.fillStyle = "#fff"; c.textAlign = "center"; c.font = "700 10px system-ui, sans-serif";
      c.fillText(`${s.businessName || "POPY ELECTRICALS"}${s.address ? " · " + s.address : ""}`.slice(0, 68), width / 2, height - 9);

      const dataUrl = canvas.toDataURL("image/png");
      ctx.openModal(
        `Statement HD PNG — ${party.name}`,
        `<img src="${dataUrl}" alt="Statement" style="width:100%;max-width:360px;display:block;margin:0 auto 12px;border-radius:10px;border:1px solid var(--border)"/>
         <div class="row-2">
           <button id="stDlBtn" class="btn btn-secondary" type="button">Download PNG</button>
           <button id="stShareBtn" class="btn btn-ok" type="button">Share WhatsApp</button>
         </div>`
      );
      document.getElementById("stDlBtn").addEventListener("click", () => {
        const a = document.createElement("a"); a.href = dataUrl; a.download = `statement-${party.name}.png`; a.click();
      });
      document.getElementById("stShareBtn").addEventListener("click", async () => {
        try {
          const blob = await (await fetch(dataUrl)).blob();
          const file = new File([blob], `statement-${party.name}.png`, { type: "image/png" });
          if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
          else { const a = document.createElement("a"); a.href = dataUrl; a.download = `statement-${party.name}.png`; a.click(); }
        } catch (e) {
          ctx.showToast("Downloaded statement PNG — attach it in WhatsApp.");
          const a = document.createElement("a"); a.href = dataUrl; a.download = `statement-${party.name}.png`; a.click();
        }
      });
    });
  }

  function openPartyLedgerModal(partyInput, partyType, ctx) {
    const isSup = partyType === "supplier";
    const col = isSup ? "suppliers" : "customers";
    const party = (partyInput && partyInput.id && (DB.getState()[col] || []).find((x) => x.id === partyInput.id)) || partyInput;
    const s = DB.getState().settings || {};
    const ledger = DB.computePartyLedger(party, partyType, DB.getState());
    const waPh = normWaPhone(party.phone);

    ctx.openModal(
      `${isSup ? "Supplier" : "Buyer"} Ledger — ${party.name}`,
      `
        <div class="summary-row" style="margin-bottom:10px">
          <div class="mini-stat"><div class="lbl">Total ${isSup ? "Bought" : "Billed"}</div><div class="val">${fmtMoney(ledger.totalBilled)}</div></div>
          <div class="mini-stat"><div class="lbl">Total Paid</div><div class="val" style="color:var(--ok)">${fmtMoney(ledger.totalPaid)}</div></div>
          <div class="mini-stat"><div class="lbl">Balance</div><div class="val" style="color:${ledger.balanceDue > 0 ? "var(--warn)" : "var(--ok)"}">${fmtMoney(ledger.balanceDue)}</div></div>
        </div>
        ${ledger.totalCommission > 0 && s.enableCommissionTracker !== false ? `<div class="badge info" style="margin-bottom:8px">Total Referral Commission: ${fmtMoney(ledger.totalCommission)}</div>` : ""}
        ${party.note ? `<div class="muted" style="margin-bottom:8px">📝 ${esc(party.note)}</div>` : ""}
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">
          <button id="plPayBtn" class="btn btn-primary btn-sm" type="button">+ Record Payment</button>
          <button id="plNewDocBtn" class="btn btn-navy btn-sm" type="button">+ New ${isSup ? "Purchase" : "Bill"}</button>
          ${s.enableStatementShare !== false ? `<button id="plPngBtn" class="btn btn-ok btn-sm" type="button">Statement PNG</button>` : ""}
          <button id="plWaBtn" class="btn btn-secondary btn-sm" type="button">WhatsApp Remind</button>
          <button id="plEditBtn" class="btn btn-secondary btn-sm" type="button">Edit Details</button>
        </div>

        <div style="margin-top:4px">
          ${ledger.timeline.length ? ledger.timeline.slice().reverse().map((ev) => {
            const doc = ev.doc;
            const pay = ev.payment;
            const photo = (doc && doc.photoUrl) || (pay && pay.photoUrl) || "";
            return `
              <details class="card" style="padding:10px;margin-bottom:8px;background:var(--bg)">
                <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px">
                  <div>
                    <div style="font-weight:700;font-size:13px">${esc(ev.title)}</div>
                    <div class="muted">${ev.date === "0000-00-00" ? "Opening" : esc(ev.date)} ${photo ? "· 📷 Proof" : ""}</div>
                  </div>
                  <div style="text-align:right">
                    <div style="font-weight:800;color:${ev.debit > 0 ? "var(--text)" : "var(--ok)"}">${ev.debit > 0 ? "+" + fmtMoney(ev.debit) : "-" + fmtMoney(ev.displayCredit !== undefined ? ev.displayCredit : ev.credit)}</div>
                    <div class="muted">Bal: ${fmtMoney(ev.runningBalance)}</div>
                  </div>
                </summary>
                <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:12px">
                  ${doc ? `
                    <div style="margin-bottom:4px"><b>Items:</b> ${esc(doc.itemsSummary || DB.buildItemsSummary(doc.items) || "Quick Total Bill")}</div>
                    <div>Subtotal: ${fmtMoney(doc.subtotal)} · Discount: ${fmtMoney(doc.discountAmount)}${doc.taxEnabled ? ` · GST: ${fmtMoney(Number(doc.cgst || 0) + Number(doc.sgst || 0))}` : ""}</div>
                    ${doc.note ? `<div class="muted" style="margin-top:4px">Note: ${esc(doc.note)}</div>` : ""}
                  ` : ""}
                  ${pay ? `
                    <div><b>Method:</b> ${esc(pay.method)} ${pay.reference ? "· Ref/Cheque: " + esc(pay.reference) : ""}</div>
                    ${pay.note ? `<div class="muted" style="margin-top:4px">Note: ${esc(pay.note)}</div>` : ""}
                  ` : ""}
                  ${photo ? `<div style="margin-top:6px"><img src="${esc(photo)}" class="rec-thumb" data-pl-zoom="${esc(photo)}" alt="Proof"/></div>` : ""}
                  <div style="display:flex;gap:6px;margin-top:8px">
                    ${doc ? `<button class="btn btn-secondary btn-sm" data-pl-edit-doc="${esc(doc.id)}" data-pl-doc-kind="${isSup ? "purchase" : "bill"}" type="button">Edit ${isSup ? "Purchase" : "Bill"}</button>
                             <button class="btn btn-danger btn-sm" data-pl-del-doc="${esc(doc.id)}" data-pl-doc-kind="${isSup ? "purchase" : "bill"}" type="button">Delete</button>` : ""}
                    ${pay ? `<button class="btn btn-secondary btn-sm" data-pl-edit-pay="${esc(pay.id)}" type="button">Edit Payment</button>
                             <button class="btn btn-danger btn-sm" data-pl-del-pay="${esc(pay.id)}" type="button">Delete</button>` : ""}
                  </div>
                </div>
              </details>`;
          }).join("") : `<div class="empty-state">No transactions yet for ${esc(party.name)}.</div>`}
        </div>
      `
    );

    document.getElementById("plPayBtn").addEventListener("click", () => openRecordPaymentModal(party, partyType, ctx));
    document.getElementById("plNewDocBtn").addEventListener("click", () => ctx.openDocForParty(partyType, party));
    if (document.getElementById("plPngBtn")) {
      document.getElementById("plPngBtn").addEventListener("click", () => openStatementPngModal(party, partyType, ledger, ctx));
    }
    document.getElementById("plWaBtn").addEventListener("click", () => {
      const upiLine = !isSup && s.upiId && ledger.balanceDue > 0
        ? `\n\nPay via UPI (${s.upiId}):\nupi://pay?pa=${encodeURIComponent(s.upiId)}&pn=${encodeURIComponent(s.upiName || s.businessName || "POPY ELECTRICALS")}&am=${Number(ledger.balanceDue).toFixed(2)}&cu=INR`
        : "";
      const msg = encodeURIComponent(`Hello ${party.name}, account summary from *${s.businessName || "POPY ELECTRICALS"}*:\nTotal ${isSup ? "Bills" : "Billed"}: ${fmtMoney(ledger.totalBilled)}\nPaid: ${fmtMoney(ledger.totalPaid)}\n*Balance: ${fmtMoney(ledger.balanceDue)}*${upiLine}\nThank you!`);
      window.open(waPh ? `https://wa.me/${waPh}?text=${msg}` : `https://wa.me/?text=${msg}`, "_blank", "noopener");
    });
    document.getElementById("plEditBtn").addEventListener("click", () => openPartyEditor(partyType, party, ctx));
    document.querySelectorAll("[data-pl-zoom]").forEach((img) =>
      img.addEventListener("click", () => ctx.openPhotoZoom(img.dataset.plZoom, party.name))
    );
    document.querySelectorAll("[data-pl-edit-doc]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const kind = btn.dataset.plDocKind;
        const col = kind === "purchase" ? "purchases" : "bills";
        const found = (DB.getState()[col] || []).find((x) => x.id === btn.dataset.plEditDoc);
        if (found && ctx.openDocEdit) ctx.openDocEdit(kind, found);
      })
    );
    document.querySelectorAll("[data-pl-del-doc]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const kind = btn.dataset.plDocKind;
        const col = kind === "purchase" ? "purchases" : "bills";
        const found = (DB.getState()[col] || []).find((x) => x.id === btn.dataset.plDelDoc);
        if (!found || !confirm(`Delete ${found.billNo || found.purchaseNo}? Stock & linked payments will be reversed and moved to Recycle Bin.`)) return;
        const cleanPay = DB.cleanupPaymentsForDoc(found.id, DB.getState());
        cleanPay.deletedPaymentIds.forEach((pid) => DB.deleteRecord("payments", pid, `Removed payment tied to deleted ${found.billNo || found.purchaseNo}`));
        if (cleanPay.updatedPayments.length) DB.batchUpsertRecords("payments", cleanPay.updatedPayments, `Reversed allocation`);
        const deltas = kind === "purchase" ? DB.computePurchaseStockDeltas(found, null) : DB.computeStockDeltas(found, null);
        DB.deleteRecord(col, found.id, `Deleted ${found.billNo || found.purchaseNo}`, DB.applyStockDeltas(DB.getState().items, deltas));
        if (ctx.refresh) ctx.refresh();
        openPartyLedgerModal(party, partyType, ctx);
      })
    );
    document.querySelectorAll("[data-pl-edit-pay]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const found = (DB.getState().payments || []).find((x) => x.id === btn.dataset.plEditPay);
        if (found) openRecordPaymentModal(party, partyType, ctx, found);
      })
    );
    document.querySelectorAll("[data-pl-del-pay]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const found = (DB.getState().payments || []).find((x) => x.id === btn.dataset.plDelPay);
        if (!found || !confirm(`Delete payment of ${fmtMoney(found.amount)}? Affected bills will revert to due.`)) return;
        const rev = DB.reversePaymentFromDocs(found, DB.getState());
        if (rev.updatedDocs.length) {
          DB.batchUpsertRecords(rev.col, rev.updatedDocs, `Reverted payment ${fmtMoney(found.amount)} on ${rev.updatedDocs.length} doc(s)`);
        }
        DB.deleteRecord("payments", found.id, `Deleted payment ${fmtMoney(found.amount)} (${party.name})`);
        if (ctx.refresh) ctx.refresh();
        openPartyLedgerModal(party, partyType, ctx);
      })
    );
  }

  window.POPY_CRM = {
    openPartyEditor,
    openRecordPaymentModal,
    openPartyLedgerModal,
    openPaymentReceiptPng,
    openStatementPngModal,
  };
})();
