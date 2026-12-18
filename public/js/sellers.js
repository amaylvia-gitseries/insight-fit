"use strict";

const $ = (id) => document.getElementById(id);

// The item photo waits here until "Save details" is pressed.
let pendingPhoto = "";
let pendingThumb; // undefined: unchanged, a data URL: new, null: removed

function showPhoto(dataUrl) {
  pendingPhoto = dataUrl || "";
  if (dataUrl) $("seller-photo-img").src = dataUrl;
  else $("seller-photo-img").removeAttribute("src");
  $("seller-photo-preview").hidden = !dataUrl;
}

// Redraws the photo as a smaller JPEG. This also drops hidden details such as GPS location.
async function shrinkPhoto(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("We could not open that photo. Try a JPEG or PNG.");
  }
  const draw = (side) => {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  };
  let main = "";
  for (const side of [1200, 1000, 800]) {
    const canvas = draw(side);
    for (const quality of [0.85, 0.7, 0.55]) {
      const url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= 880000) { main = url; break; }
    }
    if (main) break;
  }
  if (!main) throw new Error("That photo is still too large after shrinking it. Try a smaller one.");
  return { main, thumb: smallPicture(draw(360)) };
}

// A small picture for the Shop page, so the list loads quickly on a phone.
function smallPicture(canvas) {
  let url = "";
  for (const quality of [0.8, 0.65, 0.5]) {
    url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= 65000) return url;
  }
  return null;
}
function thumbFromUrl(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 360 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(smallPicture(canvas));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function fillSellerForm() {
  const s = loadSeller() || {};
  $("seller-photo").value = "";
  pendingThumb = undefined;
  $("seller-listed").checked = s.listed !== false;
  showPhoto(loadSellerPhoto());
  $("seller-item").value = s.item || "";
  $("seller-price").value = s.price || "";
  $("seller-link").value = s.link || "";
  $("seller-bank").value = s.bank || "";
  $("seller-holder").value = s.holder || "";
  $("seller-account").value = s.account || "";
  $("seller-whatsapp").value = s.whatsapp || "";
}

function sellerError(message, field) {
  $("seller-error").textContent = message ? `Problem: ${message}` : "";
  $("seller-error").hidden = !message;
  if (message && field) field.focus();
}

$("seller-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const v = (id) => $(id).value.trim();
  const data = {
    item: v("seller-item"),
    price: v("seller-price"),
    link: v("seller-link"),
    bank: v("seller-bank"),
    holder: v("seller-holder"),
    account: v("seller-account"),
    whatsapp: v("seller-whatsapp").replace(/[\s\-().+]/g, ""),
    listed: $("seller-listed").checked,
  };
  if (!data.item) return sellerError("Add the item name first.", $("seller-item"));
  if (data.link && !safeLink(data.link)) return sellerError("The payment link must start with https://", $("seller-link"));
  if (data.account && !/^[0-9 ]{6,24}$/.test(data.account)) {
    return sellerError("The account number should be digits only.", $("seller-account"));
  }
  if (data.whatsapp && !/^[1-9]\d{7,14}$/.test(data.whatsapp)) {
    return sellerError("The WhatsApp number should start with the country code, for example 2348012345678, with no + sign or leading 0.", $("seller-whatsapp"));
  }
  if (data.link) data.link = safeLink(data.link);
  sellerError("");
  const saved = storeSeller(data);
  const photoSaved = storeSellerPhoto(pendingPhoto);
  if (!saved) return say("Could not save. Your browser may be blocking storage.");
  if (!photoSaved) say("Details saved on this phone, but this phone could not keep the photo. Try a smaller photo.");
  else say("Saved on this phone. Making your link...");
  try {
    const out = await syncShare(data, pendingPhoto);
    showShare();
    say(`Saved. Your link is ready below.${out.renewed ? " Your old link had expired, so this is a new one." : ""}`);
  } catch (e) {
    say(`Saved on this phone, but the link could not be made: ${e.message}`);
  }
});

$("seller-photo").addEventListener("change", async () => {
  const file = $("seller-photo").files && $("seller-photo").files[0];
  sellerError("");
  if (!file) return;
  $("seller-status").textContent = "Preparing the photo...";
  try {
    const out = await shrinkPhoto(file);
    showPhoto(out.main);
    pendingThumb = out.thumb;
    $("seller-status").textContent = "Photo ready. Press Save details to keep it.";
  } catch (e) {
    $("seller-photo").value = "";
    $("seller-status").textContent = "";
    sellerError(e.message, $("seller-photo"));
  }
});

$("seller-photo-remove").addEventListener("click", () => {
  storeSellerPhoto(null);
  showPhoto("");
  pendingThumb = null;
  $("seller-photo").value = "";
  $("seller-status").textContent = "Photo removed. Press Save details to update your link.";
  $("seller-photo").focus();
});

$("seller-clear").addEventListener("click", () => {
  storeSeller(null);
  storeSellerPhoto(null);
  const shared = loadShare();
  if (shared) {
    fetch(`/api/items/${shared.id}`, { method: "DELETE", headers: { "x-edit-code": shared.code } }).catch(() => {});
    storeShare(null);
  }
  fillSellerForm();
  showShare();
  sellerError("");
  $("seller-status").textContent = "Details cleared.";
});

fillSellerForm();

/* ---------- the link shoppers open ---------- */

function say(message) {
  $("seller-status").textContent = message;
}
const linkFor = (id) => `${location.origin}/i/${id}`;

function showShare() {
  const s = loadShare();
  $("share-box").hidden = !s;
  if (!s) return;
  $("share-url").value = linkFor(s.id);
  $("share-open").href = linkFor(s.id);
  $("share-send").hidden = typeof navigator.share !== "function";
}

async function api(method, path, body, code) {
  const headers = {};
  if (body) headers["content-type"] = "application/json";
  if (code) headers["x-edit-code"] = code;
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = {};
  try { data = await res.json(); } catch { /* no body */ }
  if (!res.ok) {
    const err = new Error(data.error || "Something went wrong. Please try again.");
    err.status = res.status;
    throw err;
  }
  return data;
}

// Updates the seller's existing link, or makes a new one when there is none or it has expired.
async function syncShare(data, photo) {
  const body = { ...data, photo: photo || null };
  if (pendingThumb !== undefined) body.thumb = pendingThumb;
  const existing = loadShare();
  if (existing) {
    try {
      await api("PUT", `/api/items/${existing.id}`, body, existing.code);
      pendingThumb = undefined;
      return { renewed: false };
    } catch (e) {
      if (e.status !== 404 && e.status !== 403) throw e;
    }
  }
  if (photo && !body.thumb) body.thumb = await thumbFromUrl(photo);
  const made = await api("POST", "/api/items", body);
  pendingThumb = undefined;
  storeShare({ id: made.id, code: made.editCode });
  return { renewed: Boolean(existing) };
}

$("share-copy").addEventListener("click", async () => {
  const url = $("share-url").value;
  let ok = false;
  try {
    await navigator.clipboard.writeText(url);
    ok = true;
  } catch {
    try {
      $("share-url").select();
      ok = document.execCommand("copy");
    } catch { /* ignore */ }
  }
  say(ok ? "Link copied." : "Could not copy. Press and hold the link to copy it.");
});

$("share-send").addEventListener("click", async () => {
  const s = loadShare();
  if (!s) return;
  const item = (loadSeller() || {}).item || "my item";
  try {
    await navigator.share({ title: "InSight Fit", text: `Try on ${item} before you buy it:`, url: linkFor(s.id) });
  } catch { /* cancelled */ }
});

let stopTimer = 0;
$("share-stop").addEventListener("click", async () => {
  const s = loadShare();
  if (!s) return;
  if (!stopTimer) {
    $("share-stop").textContent = "Tap again to stop sharing";
    stopTimer = setTimeout(() => { stopTimer = 0; $("share-stop").textContent = "Stop sharing this item"; }, 5000);
    return;
  }
  clearTimeout(stopTimer);
  stopTimer = 0;
  $("share-stop").textContent = "Stop sharing this item";
  try {
    await api("DELETE", `/api/items/${s.id}`, null, s.code);
  } catch (e) {
    if (e.status !== 404) return say(`Could not stop sharing: ${e.message}`);
  }
  storeShare(null);
  showShare();
  say("Sharing is switched off. Your link no longer works. Your details are still saved on this phone.");
});

showShare();
