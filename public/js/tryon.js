"use strict";

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const SIZE_LIMIT = 1.5 * 1024 * 1024; // keeps both photos under the hosting limit for one request

const loading = { person: null, garment: null };

const state = {
  person: null,
  garment: null,
  garmentSmall: null, // a smaller copy of the garment photo, sent for the description
  itemId: "", // a shared item opened from a seller's link
  shared: null,
  quality: { person: [], garment: [] },
  resultId: null,
  imageUrl: "",
  shareSummary: "",
  shopSpoken: "",
  busy: false,
  brief: "",
  spoken: "",
};

/* ---------- messages ---------- */

function setResultVisible(on) {
  $("result").hidden = !on;
  $("empty").hidden = on;
}


let errorTimer;
function showError(message, focusEl) {
  clearTimeout(errorTimer);
  $("error-text").textContent = "";
  $("error").hidden = false;
  errorTimer = setTimeout(() => { $("error-text").textContent = message; }, 60);
  if (focusEl) focusEl.focus();
}
function clearError() {
  clearTimeout(errorTimer);
  $("error").hidden = true;
  $("error-text").textContent = "";
}
function say(message) { $("status").textContent = message; }
function announce(message) {
  $("announce").textContent = "";
  setTimeout(() => { $("announce").textContent = message; }, 60);
}

let tick;
function startTimer() {
  const t0 = Date.now();
  $("timer").hidden = false;
  $("timer").textContent = "Working: 0 seconds";
  tick = setInterval(() => {
    $("timer").textContent = `Working: ${Math.floor((Date.now() - t0) / 1000)} seconds`;
  }, 1000);
}
function stopTimer() {
  clearInterval(tick);
  $("timer").hidden = true;
}
function setBusy(on) {
  state.busy = on;
  $("go").setAttribute("aria-disabled", on ? "true" : "false");
  $("go").textContent = on ? "Working…" : "Try it on";
  $("retry").setAttribute("aria-disabled", on ? "true" : "false");
  if (on) startTimer(); else stopTimer();
}

async function post(url, body, timeoutMs) {
  let res;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}) });
  } catch (e) {
    if (e && e.name === "TimeoutError") {
      const slow = new Error("This is taking too long. Press Try the description again in a moment.");
      slow.timeout = true;
      throw slow;
    }
    const err = new Error(navigator.onLine === false
      ? "You seem to be offline. Check your internet connection and try again."
      : "The connection dropped before InSight Fit could answer. Check your internet connection and try again.");
    err.network = true;
    throw err;
  }
  let data = {};
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

/* ---------- photos ---------- */

async function toCanvas(file, maxSide) {
  let src;
  let w;
  let h;
  let cleanup = () => {};
  try {
    src = await createImageBitmap(file, { imageOrientation: "from-image" });
    w = src.width;
    h = src.height;
  } catch {
    const url = URL.createObjectURL(file);
    cleanup = () => URL.revokeObjectURL(url);
    src = new Image();
    src.src = url;
    await src.decode();
    w = src.naturalWidth;
    h = src.naturalHeight;
  }
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff"; // transparent PNGs would otherwise turn black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  cleanup();
  if (src.close) src.close();
  canvas.srcWidth = w;
  canvas.srcHeight = h;
  return canvas;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/* ---------- photo check ---------- */
// Simple brightness and sharpness checks so the app can say when it may be unsure.
// Tune these two numbers if the warnings are too strict or too loose.
const SHARP_MIN = 30; // the sharpest 64 px patch must score at least this
const DARK_P95 = 110; // 95% of pixels darker than this means "dark"

function measure(canvas) {
  const scale = Math.min(1, 800 / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const small = document.createElement("canvas");
  small.width = w;
  small.height = h;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  const hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0, j = 0; i < px.length; i += 4, j++) {
    const y = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    gray[j] = y;
    hist[Math.min(255, y | 0)]++;
    sum += y;
  }
  const n = w * h;
  const pct = (p) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= n * p) return v;
    }
    return 255;
  };
  // Sharpness: the best "edge strength" found in any 64 px patch. Plain fabric alone scores low,
  // but any real edge in a sharp photo scores high, so only a blurry photo scores low everywhere.
  const T = 64;
  let sharp = -1;
  for (let y0 = 0; y0 + T <= h; y0 += T) {
    for (let x0 = 0; x0 + T <= w; x0 += T) {
      let s1 = 0;
      let s2 = 0;
      let cnt = 0;
      for (let y = y0 + 1; y < y0 + T - 1; y++) {
        for (let x = x0 + 1; x < x0 + T - 1; x++) {
          const i = y * w + x;
          const l = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
          s1 += l;
          s2 += l * l;
          cnt++;
        }
      }
      const v = s2 / cnt - (s1 / cnt) * (s1 / cnt);
      if (v > sharp) sharp = v;
    }
  }
  return { mean: sum / n, p5: pct(0.05), p95: pct(0.95), sharp: sharp < 0 ? Infinity : sharp };
}

function analyse(canvas, kind) {
  const issues = [];
  const m = measure(canvas);
  if (Math.min(canvas.srcWidth, canvas.srcHeight) < 480) issues.push("small");
  if (kind === "person" && canvas.srcWidth > canvas.srcHeight * 1.1) issues.push("wide");
  if (m.p95 < DARK_P95) issues.push("dark");
  else if (m.mean > 225 && m.p5 > 170) issues.push("bright");
  if (m.sharp < SHARP_MIN) issues.push("blurry");
  return issues;
}

const CHECK_TEXT = {
  dark: "looks dark. Try a brighter spot or turn on a light.",
  bright: "looks very bright or washed out. Try softer light.",
  blurry: "may be blurry. Hold the phone steady and tap the screen to focus.",
  small: "is small, so details may be missed. Try the original photo.",
  wide: "is wider than it is tall. A full-length photo taken upright usually works better.",
};

function checkLine(kind, issues) {
  const who = kind === "person" ? "Your photo" : "The garment photo";
  if (!issues.length) return "Photo check: brightness and sharpness look fine.";
  return `Photo check: ${issues.map((c) => `${who} ${CHECK_TEXT[c]}`).join(" ")}`;
}

function smallJpeg(canvas, side) {
  const scale = Math.min(1, side / Math.max(canvas.width, canvas.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(canvas.width * scale));
  c.height = Math.max(1, Math.round(canvas.height * scale));
  c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.8);
}

// Re-draws the photo as a JPEG of at most 1600 px. This also drops hidden metadata such as GPS location.
async function prepare(file, kind) {
  let canvas;
  try {
    canvas = await toCanvas(file, 1600);
  } catch {
    throw new Error("We could not open that photo. Try a JPEG or PNG.");
  }
  let issues = [];
  try { issues = analyse(canvas, kind); } catch { /* the check is optional */ }
  for (const side of [1600, 1280, 1024]) {
    const c = side === 1600 ? canvas : await toCanvas(file, side);
    for (const quality of [0.85, 0.7, 0.55]) {
      const blob = await new Promise((resolve) => c.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= SIZE_LIMIT) return { dataUrl: await blobToDataUrl(blob), issues, small: smallJpeg(canvas, 1024) };
    }
  }
  throw new Error("That photo is still too large after shrinking it. Try a smaller one.");
}

async function loadPhoto(kind, file, input) {
  clearError();
  state[kind] = null;
  if (kind === "garment") state.garmentSmall = null;
  state.quality[kind] = [];
  $(`${kind}-preview`).hidden = true;
  $(`${kind}-check`).hidden = true;
  if (!file) return;
  say("Preparing the photo…");
  try {
    const { dataUrl, issues, small } = await prepare(file, kind);
    state[kind] = dataUrl;
    if (kind === "garment") state.garmentSmall = small;
    state.quality[kind] = issues;
    const line = checkLine(kind, issues);
    $(`${kind}-check`).textContent = line;
    $(`${kind}-check`).hidden = false;
    $(`${kind}-img`).src = dataUrl;
    $(`${kind}-preview`).hidden = false;
    say(`${kind === "person" ? "Your photo is ready." : "The garment photo is ready."} ${line} Press Next to continue.`);
  } catch (e) {
    if (input) input.value = "";
    say("");
    showError(e.message, input || $(kind));
  }
}
function track(kind, promise) {
  loading[kind] = promise;
  promise.finally(() => { if (loading[kind] === promise) loading[kind] = null; });
  return promise;
}
function onPick(kind) {
  const input = $(kind);
  return track(kind, loadPhoto(kind, input.files && input.files[0], input));
}
$("person").addEventListener("change", () => onPick("person"));
$("garment").addEventListener("change", () => onPick("garment"));

/* ---------- the seller's photo of the item (saved on this device by the seller page) ---------- */

function dataUrlToBlob(dataUrl) {
  const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: "image/jpeg" });
}
function showSellerPick() {
  const photo = loadSellerPhoto();
  const item = (loadSeller() || {}).item;
  $("seller-pick").hidden = !photo;
  if (photo) {
    $("seller-pick-text").textContent = item
      ? `The seller added a photo of "${item}". You can use it instead of choosing a garment photo.`
      : "The seller added a photo of the item. You can use it instead of choosing a garment photo.";
  }
}
$("use-seller-photo").addEventListener("click", () => {
  const photo = loadSellerPhoto();
  if (!photo) return showSellerPick();
  $("garment").value = "";
  return track("garment", loadPhoto("garment", dataUrlToBlob(photo), null));
});

/* ---------- try-on and description ---------- */

function renderDescription(d) {
  speechStop();
  $("summary").textContent = d.summary;

  const unsure = new Set(d.unsure || []);
  const rows = [
    ["Colours", d.colours.map((c) => c.name).join(", "), "colours"],
    ["Pattern", d.pattern, "pattern"],
    ["Neckline", d.neckline, "neckline"],
    ["Sleeves", d.sleeves, "sleeves"],
    ["Length", d.length, "length"],
    ["Details", d.details.join("; "), ""],
    ["Confidence", d.confidence, ""],
  ]
    .filter(([, value]) => value)
    .map(([label, value, key]) => ({ label, value, notSure: Boolean(key) && unsure.has(key) }));

  const facts = $("facts");
  facts.replaceChildren();
  for (const r of rows) {
    const row = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = r.label;
    dd.textContent = r.notSure ? `${r.value} (not sure)` : r.value;
    row.append(dt, dd);
    facts.append(row);
  }

  const list = $("clashes");
  list.replaceChildren();
  for (const line of d.clashes) {
    const li = document.createElement("li");
    li.textContent = line;
    list.append(li);
  }
  let clashNote = "";
  if (!d.clashes.length) {
    clashNote = d.clashChecked
      ? "No common colour-blindness clashes found among the colours listed."
      : "A colour check was not possible for this picture.";
  }
  $("clash-note").textContent = clashNote;
  $("clash-note").hidden = !clashNote;

  const heads = [d.caution, ...(d.notes || [])].filter(Boolean);
  if (d.confidence === "low") {
    heads.push("I am not very sure about this description. For a better one, use a clear, well-lit photo of the garment on its own.");
  }
  const headsText = heads.join(" ");
  $("caution").textContent = headsText ? `Heads up: ${headsText}` : "";
  $("caution").hidden = !headsText;

  $("result-img").alt = `Try-on result. ${d.summary}`;
  state.shareSummary = [d.summary, d.colours.length ? `Colours: ${d.colours.map((c) => c.name).join(", ")}.` : ""]
    .filter(Boolean)
    .join(" ");

  const colourSpoken = d.clashes.length
    ? `Colour check. ${d.clashes.join(" ")}`
    : `Colour check: ${clashNote.replace(/\.$/, "")}.`;
  // Short version for screen readers. "Read aloud" speaks everything shown on the page.
  state.brief = [d.summary, d.clashes.length ? colourSpoken : "", headsText ? `Heads up: ${headsText}` : ""]
    .filter(Boolean)
    .join(" ");
  state.spoken = [
    d.summary,
    ...rows.map((r) => `${r.label}: ${r.value}.${r.notSure ? " I am not sure about this." : ""}`),
    colourSpoken,
    headsText ? `Heads up: ${headsText}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  $("desc").hidden = false;
  $("speak").hidden = !canSpeak;
}

async function runDescribe() {
  $("retry").hidden = true;
  say("Writing the description…");
  const payload = { resultId: state.resultId, ...(state.itemId ? { itemId: state.itemId } : { garment: state.garmentSmall || state.garment }), quality: state.quality };
  try {
    let d;
    try {
      d = await post("/api/describe", payload, 110000);
    } catch (e) {
      if (!e.network) throw e;
      await new Promise((resolve) => setTimeout(resolve, 2000)); // a dropped connection: try once more by itself
      d = await post("/api/describe", payload, 110000);
    }
    renderDescription(d);
    say("");
    announce(`Description ready. ${state.brief}`);
  } catch (e) {
    say("");
    showError(`${e.message} Your try-on picture is still here.`);
    $("retry").hidden = false;
  }
}

async function refreshQuota() {
  try {
    const res = await fetch("/api/status");
    const s = await res.json();
    $("quota").textContent = `Test limit: ${s.remaining} of ${s.max} try-ons left today.`;
  } catch { /* the line is optional */ }
}

$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.busy) return;
  clearError();
  if (!state.person) { goTo("person"); return showError("Choose a photo of yourself first.", $("person")); }
  if (!state.garment && !state.itemId) { goTo("garment"); return showError("Choose a photo of the garment first.", $("garment")); }
  if (!$("consent").checked) return showError("Please tick the box to confirm you agree.", $("consent"));

  setBusy(true);
  clearResult();
  goTo("result");
  say("Making your try-on. This usually takes under a minute.");
  try {
    const r = await post("/api/tryon", { person: state.person, ...(state.itemId ? { itemId: state.itemId } : { garment: state.garment }), consent: true });
    state.resultId = r.id;
    $("result-img").alt = "Try-on result: you wearing the garment.";
    $("result-img").src = r.imageUrl;
    state.imageUrl = r.imageUrl;
    state.shareSummary = "";
    setResultVisible(true);
    $("another").hidden = Boolean(state.itemId);
    renderShop();
    $("result").scrollIntoView({ block: "start" });
    $("h-result").focus({ preventScroll: true });
    refreshQuota();
  } catch (e) {
    setBusy(false);
    goTo("confirm");
    showError(e.message);
    refreshQuota();
    return;
  }
  await runDescribe();
  setBusy(false);
});

$("retry").addEventListener("click", async () => {
  if (state.busy) return;
  clearError();
  setBusy(true);
  await runDescribe();
  setBusy(false);
});

/* ---------- photo tips ---------- */

const TIPS = {
  person: [
    "Ask someone to take the photo, or lean your phone on something steady and use the camera timer.",
    "Stand upright, facing the camera, with your whole body in the picture from head to feet.",
    "Stand in front of a plain wall, with nobody else in the photo.",
    "Use good light, such as near a window or with the room light on. Avoid light shining straight into the camera.",
    "Hold still and keep the phone steady so the photo is sharp.",
  ],
  garment: [
    "Lay the garment flat on a plain, light surface, or hang it on a hanger in front of a plain wall.",
    "Make sure the whole garment is in the picture, from top to bottom.",
    "Take the photo straight on, from the front, in good light.",
    "Smooth out creases and keep the phone steady, so the pattern and colours are clear.",
    "Use a photo with no watermark, writing or buttons on it. A screenshot of a video will not work well.",
  ],
};
const TIPS_INTRO = { person: "Tips for your photo.", garment: "Tips for the garment photo." };
const canSpeak = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

for (const kind of Object.keys(TIPS)) {
  const list = $(`tips-${kind}`);
  for (const tip of TIPS[kind]) {
    const li = document.createElement("li");
    li.textContent = tip;
    list.append(li);
  }
  $(`tips-${kind}-read`).hidden = !canSpeak;
}

/* ---------- reading aloud ---------- */

// The text is spoken one sentence at a time. Pause stops the speech and Resume starts the sentence
// that was cut off again. (Android Chrome cannot reliably pause in the middle of a sentence.)
// "owner" says what is being read: "result" (the description), "person" or "garment" (the photo tips).
const speech = { chunks: [], index: 0, mode: "idle", current: null, owner: "" };

function showSpeech() {
  const mine = speech.owner === "result";
  $("speak").textContent = mine && speech.mode === "speaking" ? "Pause" : mine && speech.mode === "paused" ? "Resume" : "Read aloud";
  $("stop").hidden = !(mine && speech.mode !== "idle");
  for (const kind of Object.keys(TIPS)) {
    $(`tips-${kind}-read`).textContent =
      speech.owner === kind && speech.mode !== "idle" ? "Stop reading tips" : "Read the tips aloud";
  }
  $("shop-read").textContent =
    speech.owner === "shop" && speech.mode !== "idle" ? "Stop reading" : "Read price and payment details aloud";
}
function speakNext() {
  if (speech.index >= speech.chunks.length) return speechStop();
  const u = new SpeechSynthesisUtterance(speech.chunks[speech.index]);
  u.lang = "en";
  speech.current = u;
  u.onend = () => {
    if (speech.current !== u) return;
    speech.index += 1;
    speakNext();
  };
  u.onerror = () => {
    if (speech.current === u) speechStop();
  };
  window.speechSynthesis.speak(u);
}
function speechStop() {
  speech.current = null;
  speech.index = 0;
  speech.mode = "idle";
  speech.owner = "";
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  showSpeech();
}
function startSpeech(owner, text) {
  speech.chunks = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  speech.index = 0;
  speech.owner = owner;
  window.speechSynthesis.cancel();
  speech.mode = "speaking";
  speakNext();
  showSpeech();
}
$("speak").addEventListener("click", () => {
  if (speech.owner === "result" && speech.mode === "speaking") {
    speech.current = null; // ignore the event the cancel below causes
    window.speechSynthesis.cancel();
    speech.mode = "paused";
    showSpeech();
  } else if (speech.owner === "result" && speech.mode === "paused") {
    speech.mode = "speaking";
    speakNext();
    showSpeech();
  } else {
    startSpeech("result", state.spoken);
  }
});
$("stop").addEventListener("click", () => {
  speechStop();
  $("speak").focus();
});
for (const kind of Object.keys(TIPS)) {
  $(`tips-${kind}-read`).addEventListener("click", () => {
    if (speech.owner === kind && speech.mode !== "idle") speechStop();
    else startSpeech(kind, `${TIPS_INTRO[kind]} ${TIPS[kind].join(" ")}`);
  });
}
window.addEventListener("pagehide", speechStop);

/* ---------- shop and seller ---------- */

function addFacts(list, rows) {
  list.replaceChildren();
  for (const [label, value] of rows) {
    if (!value) continue;
    const row = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value;
    row.append(dt, dd);
    list.append(row);
  }
}

// The seller's details: from a shared link when one is open, otherwise the ones saved on this device.
function currentSeller() {
  return state.shared || loadSeller();
}

function renderShop() {
  const s = currentSeller();
  const visible = Boolean(s && s.item) && !$("result").hidden;
  $("shop").hidden = !visible;
  if (!visible) return;
  addFacts($("shop-facts"), [["Item", s.item], ["Price", s.price]]);
  const link = safeLink(s.link);
  $("pay-link").hidden = !link;
  $("pay-note").hidden = !link;
  const digits = digitsOf(s.account);
  $("bank").hidden = !digits;
  addFacts($("bank-facts"), [["Bank", s.bank], ["Account name", s.holder], ["Account number", digits ? s.account : ""]]);
  $("shop-read").hidden = !canSpeak;
  const wa = digitsOf(s.whatsapp);
  $("wa-send").hidden = !(wa.length >= 8 && wa.length <= 15);
  $("share-hint").textContent = $("wa-send").hidden
    ? "Share the try-on opens your phone's share menu, where you choose who to send it to. This seller has not added a contact number."
    : "Message on WhatsApp opens a chat with the seller that has your note, the description and a link to your try-on picture. The link stops working after about a day. Share the try-on lets you choose any other app.";

  const parts = [`Item: ${s.item}.`];
  if (s.price) parts.push(`Price: ${s.price}.`);
  parts.push("This is a style preview, not a fit guarantee. Confirm your size with the seller before you pay.");
  if (link) {
    parts.push("To pay on the seller's payment page, choose the button that says I like how this looks, pay. You will leave this page.");
  }
  if (digits) {
    parts.push("To pay by bank transfer, use these details.");
    if (s.bank) parts.push(`Bank: ${s.bank}.`);
    if (s.holder) parts.push(`Account name: ${s.holder}.`);
    parts.push(`Account number: ${digits.split("").join(" ")}.`);
  }
  state.shopSpoken = parts.join(" ");
}

function shopSay(message) {
  $("shop-status").textContent = "";
  setTimeout(() => { $("shop-status").textContent = message; }, 60);
}

$("pay-link").addEventListener("click", () => {
  const link = safeLink((currentSeller() || {}).link);
  if (link) window.open(link, "_blank", "noopener,noreferrer");
});

$("copy-acct").addEventListener("click", async () => {
  const digits = digitsOf((currentSeller() || {}).account);
  let ok = false;
  try {
    await navigator.clipboard.writeText(digits);
    ok = true;
  } catch {
    try {
      const box = document.createElement("textarea");
      box.value = digits;
      document.body.append(box);
      box.select();
      ok = document.execCommand("copy");
      box.remove();
    } catch { /* fall through */ }
  }
  shopSay(ok ? "Account number copied." : "Could not copy. Please copy the number from the screen.");
});

function tryOnLink() {
  return state.imageUrl ? new URL(state.imageUrl, location.href).href : "";
}

function shareText(link) {
  const s = currentSeller() || {};
  const note = $("share-note").value.trim();
  const head = `Try-on from InSight Fit${s.item ? ` for ${s.item}` : ""}${s.price ? ` (${s.price})` : ""}.`;
  return [
    head,
    link ? `My try-on picture (this link works for about a day): ${link}` : "",
    state.shareSummary,
    note ? `My note: ${note}` : "",
    "This is a style preview, not a fit guarantee.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// Opens a WhatsApp chat with the seller, with the message already written.
$("wa-send").addEventListener("click", () => {
  const number = digitsOf((currentSeller() || {}).whatsapp);
  if (!number) return;
  window.open(`https://wa.me/${number}?text=${encodeURIComponent(shareText(tryOnLink()))}`, "_blank", "noopener,noreferrer");
  shopSay("WhatsApp is opening with your message ready. Press Send there.");
});

$("share").addEventListener("click", async () => {
  let file = null;
  try {
    const blob = await (await fetch(state.imageUrl)).blob();
    file = new File([blob], "insight-fit-tryon.jpg", { type: blob.type || "image/jpeg" });
  } catch { /* the message can still be shared without the picture */ }
  const attach = Boolean(file && navigator.canShare && navigator.canShare({ files: [file] }));
  const text = shareText(attach ? "" : tryOnLink()); // without the picture attached, the message carries a link to it
  const payload = { title: "InSight Fit try-on", text };
  if (attach) payload.files = [file];
  if (navigator.share) {
    try {
      await navigator.share(payload);
      shopSay("Shared.");
    } catch (e) {
      if (e && e.name !== "AbortError") shopSay("Sharing did not work. Nothing was sent.");
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    shopSay("Sharing is not available here, so the message was copied. Paste it into a chat with the seller.");
  } catch {
    shopSay("Sharing is not available in this browser.");
  }
});

$("shop-read").addEventListener("click", () => {
  if (speech.owner === "shop" && speech.mode !== "idle") speechStop();
  else startSpeech("shop", state.shopSpoken);
});

/* ---------- start over ---------- */

function clearResult() {
  speechStop();
  state.resultId = null;
  state.imageUrl = "";
  state.shareSummary = "";
  $("shop").hidden = true;
  $("share-note").value = "";
  $("shop-status").textContent = "";
  $("desc").hidden = true;
  $("retry").hidden = true;
  $("result-img").removeAttribute("src");
  setResultVisible(false);
}

$("reset").addEventListener("click", () => {
  $("form").reset();
  state.person = state.garment = state.garmentSmall = null;
  state.quality = { person: [], garment: [] };
  for (const id of ["person-check", "garment-check"]) {
    $(id).hidden = true;
    $(id).textContent = "";
  }
  $("person-preview").hidden = true;
  $("garment-preview").hidden = true;
  clearResult();
  goTo("person");
});

$("another").addEventListener("click", () => {
  clearResult();
  state.garment = state.garmentSmall = null;
  state.quality.garment = [];
  $("garment").value = "";
  $("garment-preview").hidden = true;
  $("garment-check").hidden = true;
  goTo("garment");
});

/* ---------- steps: one screen at a time ---------- */

const ORDER = ["person", "garment", "confirm", "result"];
const HEADING = { person: "h-person", garment: "h-garment", confirm: "h-go" };
const STEP_TITLE = { person: "Your photo", garment: "The garment", confirm: "Confirm and try it on" };
const wiz = { current: "person" };
const screenEl = (name) => document.querySelector(`[data-screen="${name}"]`);
const flow = () => (state.itemId ? ["person", "confirm"] : ["person", "garment", "confirm"]);

function canEnter(name) {
  if (name === "person") return true;
  if (name === "garment") return Boolean(state.person) && !state.itemId;
  if (name === "confirm") return Boolean(state.person) && Boolean(state.garment || state.itemId);
  if (name === "result") return Boolean(state.resultId) || state.busy;
  return false;
}
function fallbackStep() {
  if (!state.person) return "person";
  if (!state.garment && !state.itemId) return "garment";
  return "confirm";
}
function syncItemCard() {
  $("item-card").hidden = !state.shared || wiz.current === "result";
}
function renderProgress(name) {
  const f = flow();
  const i = f.indexOf(name);
  $("progress").hidden = i < 0;
  f.forEach((s, n) => {
    const h = $(HEADING[s]);
    h.querySelector(".num").textContent = String(n + 1);
    h.setAttribute("aria-label", `Step ${n + 1} of ${f.length}: ${STEP_TITLE[s]}`);
  });
  if (i < 0) return;
  $("step-count").textContent = `Step ${i + 1} of ${f.length}`;
  [...$("progress-bar").children].forEach((seg, n) => {
    seg.hidden = n >= f.length;
    seg.dataset.state = n < i ? "done" : n === i ? "now" : "todo";
  });
}
function renderReview() {
  $("review-person").src = state.person;
  if (state.itemId) {
    $("review-garment").src = `/api/items/${encodeURIComponent(state.itemId)}/thumb`;
    $("review-garment-name").textContent = `The seller's item: ${state.shared.item}`;
  } else {
    $("review-garment").src = state.garment;
    $("review-garment-name").textContent = "The garment";
  }
  $("edit-garment").hidden = Boolean(state.itemId);
}

function goTo(name, { push = true, focus = true } = {}) {
  if (!canEnter(name)) name = fallbackStep();
  const dir = ORDER.indexOf(name) >= ORDER.indexOf(wiz.current) ? "forward" : "back";
  speechStop();
  clearError();
  if (!state.busy) say("");
  for (const s of ORDER) screenEl(s).hidden = s !== name;
  screenEl(name).dataset.enter = dir;
  wiz.current = name;
  renderProgress(name);
  syncItemCard();
  if (name === "confirm") renderReview();
  if (push) history.pushState({ step: name }, "");
  if (focus) {
    $("wizard").scrollIntoView({ block: "start" });
    const heading = HEADING[name] || (state.resultId ? "h-result" : "h-working");
    $(heading).focus({ preventScroll: true });
  }
}

async function advance(kind) {
  clearError();
  if (loading[kind]) {
    say("Please wait a moment. The photo is still being prepared.");
    await loading[kind];
  }
  if (!state[kind]) {
    return showError(kind === "person" ? "Choose a photo of yourself first." : "Choose a photo of the garment first.", $(kind));
  }
  goTo(kind === "person" && !state.itemId ? "garment" : "confirm");
}
$("next-person").addEventListener("click", () => advance("person"));
$("next-garment").addEventListener("click", () => advance("garment"));
$("back-garment").addEventListener("click", () => goTo("person"));
$("back-confirm").addEventListener("click", () => goTo(state.itemId ? "person" : "garment"));
$("edit-person").addEventListener("click", () => goTo("person"));
$("edit-garment").addEventListener("click", () => goTo("garment"));

// The phone's Back button moves between steps instead of leaving the fitting room.
window.addEventListener("popstate", (e) => {
  const step = e.state && e.state.step;
  if (!step) return;
  if (state.busy && step !== "result") return goTo("result");
  goTo(step, { push: false });
});

/* ---------- view the try-on picture larger ---------- */

const viewer = $("viewer");
function setZoom(on) {
  viewer.dataset.zoom = on ? "in" : "out";
  $("viewer-zoom").textContent = on ? "Zoom out" : "Zoom in";
}
function openViewer() {
  const src = $("result-img").getAttribute("src");
  if (!src) return;
  if (typeof viewer.showModal !== "function") {
    window.open(src, "_blank", "noopener");
    return;
  }
  $("viewer-img").src = src;
  $("viewer-img").alt = $("result-img").alt;
  setZoom(false);
  viewer.showModal();
}
$("result-open").addEventListener("click", openViewer);
$("result-view").addEventListener("click", openViewer);
$("viewer-close").addEventListener("click", () => viewer.close());
$("viewer-zoom").addEventListener("click", () => setZoom(viewer.dataset.zoom !== "in"));
$("viewer-img").addEventListener("click", () => setZoom(viewer.dataset.zoom !== "in"));
viewer.addEventListener("click", (e) => { if (e.target === viewer) viewer.close(); });

refreshQuota();
showSellerPick();
history.replaceState({ step: "person" }, "");
goTo("person", { push: false, focus: false });
delete screenEl("person").dataset.enter; // no slide-in when the page first opens

/* ---------- a seller's shared item, opened from a link like /i/abc123 ---------- */

async function openSharedItem(id) {
  try {
    const res = await fetch(`/api/items/${encodeURIComponent(id)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "This item link is not available any more. Ask the seller for a new one.");
    state.shared = data;
    state.sharedId = id;
    state.itemId = data.hasPhoto ? id : ""; // without a photo, the shopper adds their own garment photo
    $("item-name").textContent = data.item;
    $("item-price").textContent = data.price ? `Price: ${data.price}` : "";
    if (data.hasPhoto) {
      $("item-img").src = `/api/items/${encodeURIComponent(id)}/photo`;
      $("item-img").alt = `The seller's photo of ${data.item}`;
      $("item-img").hidden = false;
      $("try-lede").textContent = "The seller's item is ready. Add a photo of yourself, press Next, then confirm. This is a style preview, not a guarantee of fit.";
    }
    syncItemCard();
    renderProgress(wiz.current);
    announce(`Item: ${data.item}.${data.price ? ` Price: ${data.price}.` : ""} Add a photo of yourself, then press Next.`);
  } catch (e) {
    $("item-missing").textContent = e.message;
    $("item-missing").hidden = false;
  }
}
$("report-item").addEventListener("click", async () => {
  if (!state.sharedId) return;
  $("report-status").textContent = "Sending...";
  try {
    const res = await fetch(`/api/items/${encodeURIComponent(state.sharedId)}/report`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    if (!res.ok) throw new Error("not sent");
    $("report-status").textContent = "Thank you. If other people report this item too, it will be taken down.";
  } catch {
    $("report-status").textContent = "The report could not be sent. Please try again.";
  }
});

const sharedMatch = /^\/i\/([A-Za-z0-9_-]{6,32})\/?$/.exec(location.pathname);
if (sharedMatch) openSharedItem(sharedMatch[1]);
