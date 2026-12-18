"use strict";

// Seller details live in this browser only (localStorage). Shared by the fitting room and the seller page.
const SELLER_KEY = "insight-seller";

function loadSeller() {
  try {
    const raw = localStorage.getItem(SELLER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function storeSeller(data) {
  try {
    if (data) localStorage.setItem(SELLER_KEY, JSON.stringify(data));
    else localStorage.removeItem(SELLER_KEY);
    return true;
  } catch {
    return false;
  }
}
// The seller's photo of the item is kept separately because it is much larger (a small JPEG as a data URL).
const SELLER_PHOTO_KEY = "insight-seller-photo";
function loadSellerPhoto() {
  try {
    const v = localStorage.getItem(SELLER_PHOTO_KEY);
    return v && v.startsWith("data:image/jpeg;base64,") ? v : "";
  } catch {
    return "";
  }
}
function storeSellerPhoto(dataUrl) {
  try {
    if (dataUrl) localStorage.setItem(SELLER_PHOTO_KEY, dataUrl);
    else localStorage.removeItem(SELLER_PHOTO_KEY);
    return true;
  } catch {
    return false;
  }
}
// The id and private edit code of the seller's shared item, so a later Save updates the same link.
const SHARE_KEY = "insight-seller-share";
function loadShare() {
  try {
    const v = JSON.parse(localStorage.getItem(SHARE_KEY));
    return v && typeof v.id === "string" && typeof v.code === "string" ? v : null;
  } catch {
    return null;
  }
}
function storeShare(v) {
  try {
    if (v) localStorage.setItem(SHARE_KEY, JSON.stringify(v));
    else localStorage.removeItem(SHARE_KEY);
  } catch { /* ignore */ }
}
// Only https links are ever opened.
function safeLink(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" ? u.href : "";
  } catch {
    return "";
  }
}
function digitsOf(value) {
  return String(value || "").replace(/\D/g, "");
}
