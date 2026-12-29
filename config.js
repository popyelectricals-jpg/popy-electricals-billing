/**
 * POPY ELECTRICALS — App Configuration
 * Zero plaintext passwords, Team PINs, or GitHub PATs are stored here.
 *
 * Security model:
 * 1. Real server-side auth: Firebase Email/Password Auth + strict firestore.rules allowlist.
 * 2. Google Sheets sync: Apps Script verifies TEAM_PIN from Google Script Properties
 *    with failed-attempt lockout.
 * 3. Device Lock Screen: Salted SHA-256 PIN gate with 5-attempt lockout.
 *    Leave `pinHash` empty to let the owner set a device lock PIN on first unlock,
 *    or generate a salted SHA-256 hash and paste it here.
 */
window.POPY_CONFIG = {
  business: {
    name: "POPY ELECTRICALS",
    tagline: "Electricals & Hardware",
    address: "Opposite PKSHSS Kanjiramkulam, Pin : 695524",
    phones: ["9495154291", "9495408991"],
    billPrefix: "PE",
    estimatePrefix: "EST",
    defaultNote: "Thank you for shopping with POPY ELECTRICALS. Regards!",
  },

  // GST is OFF by default and can be toggled on per bill or in Settings anytime.
  defaultTax: {
    enabled: false,
    gstRate: 18, // Split equally into CGST (9%) + SGST (9%)
  },

  // Payment & Google Review links (editable anytime in Settings; synced to Firebase + Sheets)
  defaultPaymentLinks: {
    upiId: "",
    upiName: "POPY ELECTRICALS",
    googleReviewUrl: "",
  },

  // Starter items (optional 1-tap load inside Items page if catalog is empty).
  starterItems: [
    { id: "wire-1-5sq", name: "FR PVC Wire 1.5 sq.mm (90m)", sku: "WIR-15", category: "Wires & Cables", unit: "roll", mrp: 2100, price: 1850, stock: 25, lowStock: 5, gstRate: 18 },
    { id: "wire-2-5sq", name: "FR PVC Wire 2.5 sq.mm (90m)", sku: "WIR-25", category: "Wires & Cables", unit: "roll", mrp: 3250, price: 2890, stock: 18, lowStock: 5, gstRate: 18 },
    { id: "led-bulb-9w", name: "LED Bulb 9W Cool Daylight", sku: "LED-09", category: "Lighting", unit: "pcs", mrp: 120, price: 95, stock: 60, lowStock: 10, gstRate: 12 },
    { id: "led-tube-20w", name: "LED Batten Tube 20W", sku: "LED-20", category: "Lighting", unit: "pcs", mrp: 290, price: 220, stock: 30, lowStock: 6, gstRate: 12 },
    { id: "switch-6a", name: "Modular Switch 6A", sku: "SW-06", category: "Switches", unit: "pcs", mrp: 45, price: 32, stock: 120, lowStock: 20, gstRate: 18 },
    { id: "socket-6a", name: "Modular Socket 6A", sku: "SK-06", category: "Switches", unit: "pcs", mrp: 95, price: 72, stock: 80, lowStock: 15, gstRate: 18 },
    { id: "mcb-16a", name: "MCB Single Pole 16A", sku: "MCB-16", category: "Protection", unit: "pcs", mrp: 245, price: 195, stock: 35, lowStock: 8, gstRate: 18 },
    { id: "pvc-pipe-20mm", name: "PVC Conduit Pipe 20mm", sku: "PVC-20", category: "Conduits", unit: "pcs", mrp: 135, price: 105, stock: 50, lowStock: 10, gstRate: 18 },
    { id: "ceiling-fan-1200", name: "Ceiling Fan 1200mm High Speed", sku: "FAN-12", category: "Fans", unit: "pcs", mrp: 2450, price: 2050, stock: 10, lowStock: 3, gstRate: 18 },
    { id: "insulation-tape", name: "PVC Insulation Tape", sku: "ACC-TP", category: "Accessories", unit: "pcs", mrp: 25, price: 18, stock: 100, lowStock: 20, gstRate: 18 },
  ],

  // Client-side salted SHA-256 hash for fast shop-counter lock screen.
  // Never store a plaintext PIN here.
  auth: {
    salt: "popy-electricals-2026",
    pinHash: "", // Set via Settings -> Device Lock PIN, or paste salted SHA-256 hex hash
    maxAttempts: 5,
    lockoutSeconds: 300, // 5-minute lockout after 5 wrong attempts
    signOutOnMaxLockout: false, // Set true to auto sign-out Firebase on repeated lockouts
  },

  // Public Firebase client identifiers (real protection is enforced in firestore.rules)
  firebase: {
    apiKey: "AIzaSyAm04-ynYnE0SsR9S3BoqNIB-R8KOtbx7M",
    authDomain: "popyelectricals-21953.firebaseapp.com",
    databaseURL: "https://popyelectricals-21953-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "popyelectricals-21953",
    storageBucket: "popyelectricals-21953.firebasestorage.app",
    messagingSenderId: "435000206839",
    appId: "1:435000206839:web:e9f52deab43449dbce3af2",
    measurementId: "G-0CJND0TRQQ",
  },

  googleSheets: {
    spreadsheetId: "10MB5eKanYr-o3cC4-sJhGaHoTCLmws-O_HqU8B4_R2Q",
    // Deployed Google Apps Script Web App (/exec) URL
    webAppUrl: "https://script.google.com/macros/s/AKfycbwbeRW85xZqih93nW3YuOnEmCAL6aTOI_h-XCmLnAHxlermdn9jVcMlJ98v3n_d5lmN/exec",
  },
};
