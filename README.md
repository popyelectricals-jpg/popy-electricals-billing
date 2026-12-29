# POPY ELECTRICALS — Billing, Estimate & Inventory PWA

Mobile-first installable billing, estimate, inventory, and expense app for **POPY ELECTRICALS** (`Opposite PKSHSS Kanjiramkulam, Pin : 695524` · Ph: `9495154291`, `9495408991`).

## Quick Setup Checklist

### 1. Firebase Security Setup (`popyelectricals-21953`)
1. Go to **Authentication → Sign-in method → Enable Email/Password** (leave Email link OFF; no public signup).
2. Go to **Authentication → Users → Add user** and create an account for each allowed staff/owner email.
   - To **instantly kill access** for any user later: **Disable** or **Delete** their user here.
3. Go to **Firestore Database → Create database** (Production mode, `asia-south1`).
4. Paste `firestore.rules` into **Firestore Database → Rules**, add your allowed email(s) to `allowedEmails()`, and click **Publish**.

### 2. Google Sheets Automatic Backup Mirror
1. Open your Google Sheet: `https://docs.google.com/spreadsheets/d/10MB5eKanYr-o3cC4-sJhGaHoTCLmws-O_HqU8B4_R2Q/edit`
2. Go to **Extensions → Apps Script**, replace `Code.gs` with `apps-script/Code.gs`, and click **Save**.
3. Open **Project Settings → Script Properties** and add:
   - Property: `TEAM_PIN`
   - Value: your chosen secret passcode (6–8+ chars recommended)
4. Click **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
5. Copy the `/exec` URL and paste it in **Settings → Google Apps Script Web App URL** (or in `config.js`).

### 3. Run Automated Tests
```powershell
node --check config.js
node --check db.js
node --check app.js
node --check sw.js
node --check apps-script/Code.gs
node tests/sync-tests.js
```
