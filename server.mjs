// InSight Fit server. It runs on your own computer (node server.mjs) and on Vercel (api/index.js).
// Both API keys stay here, on the server. The browser never sees them.
// Shopper photos are never stored. A seller's item (name, price, payment details, one photo)
// is stored for 30 days only when the seller presses Save, so shoppers can open the seller's link.

import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Clothsy, ClothsyError, TryOnTimeoutError, friendlyMessage, MAX_IMAGE_BYTES } from "clothsy-ai";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JSON_LIMIT = 12 * 1024 * 1024;
const RESULT_LIMIT = 15 * 1024 * 1024;
const IMAGE_LIMIT = typeof MAX_IMAGE_BYTES === "number" ? MAX_IMAGE_BYTES : 4 * 1024 * 1024;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PHOTO_CHARS_MAX = 900000; // a data URL; about 650 KB of JPEG
const ITEM_TTL = 30 * 24 * 3600;
const DAY_TTL = 2 * 24 * 3600;
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const dayKey = () => new Date().toISOString().slice(0, 10);
const SHOP_KEY = "shop:index"; // listed items, newest first
const SHOP_MAX_LISTED = 200;
const SHOP_PAGE = 48;
const REPORT_LIMIT = 3; // this many different people reporting an item takes it down
const THUMB_CHARS_MAX = 70000;

// ---- storage: in memory (own computer, tests) or Upstash Redis (Vercel) ----
export function memoryStore() {
  const m = new Map();
  const z = new Map(); // sorted lists: key -> Map(member -> score)
  const live = (k) => {
    const e = m.get(k);
    if (!e) return null;
    if (e.exp && e.exp < Date.now()) {
      m.delete(k);
      return null;
    }
    return e;
  };
  return {
    async get(k) { const e = live(k); return e ? e.v : null; },
    async set(k, v, ttl) { m.set(k, { v: String(v), exp: ttl ? Date.now() + ttl * 1000 : 0 }); },
    async del(k) { m.delete(k); },
    async expire(k, ttl) { const e = live(k); if (e) e.exp = Date.now() + ttl * 1000; },
    async incr(k, ttl) {
      const e = live(k);
      const n = (e ? Number(e.v) : 0) + 1;
      m.set(k, { v: String(n), exp: Date.now() + ttl * 1000 });
      return n;
    },
    async decr(k) { const e = live(k); if (e) e.v = String(Math.max(0, Number(e.v) - 1)); },
    async mget(keys) { return keys.map((k) => { const e = live(k); return e ? e.v : null; }); },
    async zadd(k, score, member) { if (!z.has(k)) z.set(k, new Map()); z.get(k).set(member, Number(score)); },
    async zrem(k, member) { if (z.has(k)) z.get(k).delete(member); },
    async zrevrange(k, start, stop) {
      const all = [...(z.get(k) || new Map())].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
      return all.slice(start, stop + 1);
    },
    async ztrim(k, keep) {
      const all = [...(z.get(k) || new Map())].sort((a, b) => b[1] - a[1]);
      for (const [member] of all.slice(keep)) z.get(k).delete(member);
    },
  };
}

export function upstashStore({ url, token, fetchImpl = fetch }) {
  const base = String(url).replace(/\/+$/, "");
  async function call(suffix, body) {
    const r = await fetchImpl(base + suffix, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || j === null) throw new Error(`storage answered ${r.status}`);
    return j;
  }
  async function one(cmd) {
    const j = await call("", cmd);
    if (j.error) throw new Error(j.error);
    return j.result;
  }
  return {
    get: (k) => one(["GET", k]),
    set: async (k, v, ttl) => { await one(ttl ? ["SET", k, String(v), "EX", String(ttl)] : ["SET", k, String(v)]); },
    del: async (k) => { await one(["DEL", k]); },
    expire: async (k, ttl) => { await one(["EXPIRE", k, String(ttl)]); },
    incr: async (k, ttl) => {
      const j = await call("/pipeline", [["INCR", k], ["EXPIRE", k, String(ttl)]]);
      if (!Array.isArray(j) || j[0]?.error) throw new Error(j?.[0]?.error || "storage error");
      return Number(j[0].result);
    },
    decr: async (k) => { await one(["DECR", k]); },
    mget: async (keys) => (keys.length ? await one(["MGET", ...keys]) : []),
    zadd: async (k, score, member) => { await one(["ZADD", k, String(score), member]); },
    zrem: async (k, member) => { await one(["ZREM", k, member]); },
    zrevrange: async (k, start, stop) => (await one(["ZREVRANGE", k, String(start), String(stop)])) || [],
    ztrim: async (k, keep) => { await one(["ZREMRANGEBYRANK", k, "0", String(-(keep + 1))]); },
  };
}

// A try-on result is handed to the browser as a signed token, so the server keeps nothing in memory.
function signResult(secret, url) {
  const payload = b64u(JSON.stringify({ u: url, e: Date.now() + 23 * 3600 * 1000 }));
  return `${payload}.${b64u(createHmac("sha256", secret).update(payload).digest())}`;
}
function openResult(secret, token) {
  if (typeof token !== "string" || token.length > 2500) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const want = createHmac("sha256", secret).update(payload).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const o = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return o && o.e > Date.now() && typeof o.u === "string" ? o.u : null;
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT = [
  "You describe clothing for shoppers who are blind, have low vision, or are colour-blind.",
  "You get two images. Image 1 is the garment's own product photo. Image 2 is a try-on picture of the shopper wearing it.",
  "Rules:",
  "- Describe only the garment and how it sits: colour, pattern, neckline, sleeves, length, buttons, pockets, belt, how the fabric looks, and where it ends on the body (for example 'to mid-calf').",
  "- Take colours from image 1, because a try-on picture can shift colours. Take length and fit from image 2.",
  "- Name colours in plain everyday words with a light, dark, bright or muted qualifier, such as 'dark navy blue' or 'pale sky blue'. No hex codes and no brand colour names.",
  "- Never comment on the person's body, skin, face, weight or age. Never say whether the garment is flattering or suits them.",
  "- Never guess what you cannot see, such as fabric content, brand, size or price. If you are unsure, say so and lower your confidence.",
  "- Use short, plain sentences that sound natural when read aloud. No emoji and no markdown.",
  "- If the message lists automatic photo checks, take them seriously and say you are unsure about the fields they affect.",
  "Reply with JSON only, using exactly these keys:",
  "summary: 2 to 4 short sentences, at most 60 words, written to be read aloud.",
  "colours: array of up to 6 objects, main colour first. Each object has name (plain colour words as above), family (exactly one of: red, orange, yellow, green, blue, purple, pink, brown, grey, black, white; cream and beige count as white or brown) and tone (exactly one of: light, medium, dark).",
  "pattern: for example 'solid' or 'thin vertical stripes'.",
  "neckline: short text.",
  "sleeves: short text.",
  "length: short text.",
  "details: array of up to 5 short strings, for example buttons, pockets, belt.",
  "unsure: array of any of these field names that you cannot judge from the images: colours, pattern, neckline, sleeves, length. Use an empty array when you are sure of everything.",
  "confidence: one of 'high', 'medium', 'low'.",
  "caution: empty string, unless the image is blurry, dark or cropped, or the colours may be unreliable. Then say so in one sentence.",
].join("\n");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseImage(value, label) {
  if (typeof value !== "string" || !value.startsWith("data:")) {
    throw new HttpError(400, `${label} is missing.`);
  }
  const cut = value.indexOf(";base64,");
  if (cut < 0 || cut > 40) throw new HttpError(400, `${label} could not be read.`);
  const mime = value.slice(5, cut);
  const buf = Buffer.from(value.slice(cut + 8), "base64");
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const okType = (mime === "image/jpeg" && isJpeg) || (mime === "image/png" && isPng);
  if (!okType) throw new HttpError(400, `${label} must be a JPEG or PNG.`);
  if (buf.length > IMAGE_LIMIT) throw new HttpError(413, `${label} is over 4 MB.`);
  return { buf, mime };
}

function readJson(req, limit = JSON_LIMIT) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"] || 0) > limit) {
      return reject(new HttpError(413, "The photos are too large."));
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        chunks.length = 0;
        reject(new HttpError(413, "The photos are too large."));
      } else {
        chunks.push(c);
      }
    });
    req.on("end", () => {
      if (done) return;
      if (size === 0 && req.body && typeof req.body === "object") return resolve(req.body); // already parsed by the host
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "That request could not be read."));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v, n, max) => (Array.isArray(v) ? v.map((x) => text(x, max)).filter(Boolean).slice(0, n) : []);

const FAMILIES = ["red", "orange", "yellow", "green", "blue", "purple", "pink", "brown", "grey", "black", "white"];
const TONES = ["light", "medium", "dark"];
const FIELDS = ["colours", "pattern", "neckline", "sleeves", "length"];
const QUALITY_CODES = ["dark", "bright", "blurry", "small", "wide"];

// Colour pairs that people with colour blindness commonly mix up. A guide, not a medical test.
const CLASH_PAIRS = [
  ["red", "green", "red-green"],
  ["red", "brown", "red-green"],
  ["green", "brown", "red-green"],
  ["green", "orange", "red-green"],
  ["green", "grey", "red-green"],
  ["pink", "grey", "red-green"],
  ["blue", "purple", "red-green"],
  ["blue", "green", "blue-yellow"],
  ["yellow", "white", "blue-yellow"],
];

const GARMENT_NOTES = {
  dark: "The garment photo looks dark, so the colour names may be off.",
  bright: "The garment photo looks very bright or washed out, so the colour names may be off.",
  blurry: "The garment photo may be blurry, so the pattern and small details may be off.",
  small: "The garment photo is small, so fine details may be missed.",
};
const PERSON_NOTES = {
  dark: "Your photo looks dark, so the length and fit may be less accurate.",
  blurry: "Your photo may be blurry, so the length and fit may be less accurate.",
  small: "Your photo is small, so the length and fit may be less accurate.",
};

function cleanColours(v) {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, 6)
    .map((c) =>
      typeof c === "string"
        ? { name: text(c, 40), family: "", tone: "" }
        : { name: text(c?.name, 40), family: FAMILIES.includes(c?.family) ? c.family : "", tone: TONES.includes(c?.tone) ? c.tone : "" },
    )
    .filter((c) => c.name);
}

function cleanQuality(q) {
  const o = q && typeof q === "object" ? q : {};
  const pick = (v) => (Array.isArray(v) ? QUALITY_CODES.filter((c) => v.includes(c)) : []);
  return { person: pick(o.person), garment: pick(o.garment) };
}

function qualityNotes(q) {
  return [...q.garment.map((c) => GARMENT_NOTES[c]), ...q.person.map((c) => PERSON_NOTES[c])].filter(Boolean);
}

function findClashes(colours) {
  const found = [];
  const seen = new Set();
  for (let i = 0; i < colours.length; i++) {
    for (let j = i + 1; j < colours.length; j++) {
      const a = colours[i];
      const b = colours[j];
      if (!a.family || !b.family) continue;
      const rule = CLASH_PAIRS.find(([x, y]) => (a.family === x && b.family === y) || (a.family === y && b.family === x));
      if (!rule) continue;
      const farApart = (a.tone === "light" && b.tone === "dark") || (a.tone === "dark" && b.tone === "light");
      if (farApart) continue; // a big light/dark difference helps
      const key = [a.family, b.family].sort().join("-");
      if (seen.has(key)) continue;
      seen.add(key);
      const first = a.name.charAt(0).toUpperCase() + a.name.slice(1);
      found.push(`${first} and ${b.name} can look alike to some people with ${rule[2]} colour blindness.`);
    }
  }
  return found.slice(0, 3);
}

function cleanDescription(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const out = {
    summary: text(o.summary, 700),
    colours: cleanColours(o.colours),
    pattern: text(o.pattern, 120),
    neckline: text(o.neckline, 120),
    sleeves: text(o.sleeves, 120),
    length: text(o.length, 120),
    details: list(o.details, 5, 120),
    unsure: FIELDS.filter((f) => Array.isArray(o.unsure) && o.unsure.includes(f)),
    confidence: ["high", "medium", "low"].includes(o.confidence) ? o.confidence : "low",
    caution: text(o.caution, 300),
  };
  if (!out.summary) throw new HttpError(502, "The description came back empty. Please try again.");
  return out;
}

// Adds the colour check and the photo-quality notes, and lowers confidence when the photos are poor.
function finishDescription(out, quality) {
  const notes = qualityNotes(quality);
  const rank = { high: 3, medium: 2, low: 1 };
  const capped = notes.length >= 2 ? "low" : notes.length === 1 ? "medium" : "high";
  if (rank[capped] < rank[out.confidence]) out.confidence = capped;
  const unsure = new Set(out.unsure);
  if (quality.garment.includes("dark") || quality.garment.includes("bright")) unsure.add("colours");
  if (quality.garment.includes("blurry") || quality.garment.includes("small")) unsure.add("pattern");
  out.unsure = FIELDS.filter((f) => unsure.has(f));
  out.notes = notes;
  out.clashes = findClashes(out.colours);
  out.clashChecked = out.colours.filter((c) => c.family).length >= 2;
  return out;
}

function versionParts(v) {
  return v.split(".").map(Number);
}
function newerFirst(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] || 0) - (x[i] || 0);
    if (d) return d;
  }
  return 0;
}

export function createApp(options = {}) {
  const {
    clothsy,
    geminiApiKey,
    geminiModel,
    geminiBaseUrl = "https://generativelanguage.googleapis.com/v1beta",
    maxTryons = 10, // try-ons per day, shared by everyone
    perVisitor = 5, // try-ons per day for one visitor
    maxItemsPerVisitor = 10,
    geminiTimeoutMs = 40000, // one Gemini call
    describeBudgetMs = 75000, // all Gemini calls for one description
    maxItemsPerDay = 200,
    fetchImpl = fetch,
    allowHttpResults = false,
    publicDir = path.join(HERE, "public"),
    store = memoryStore(),
    itemsEnabled = true,
    trustHost = false, // true on Vercel, where the public address is not localhost
    secret = randomBytes(32),
    adminCode = "", // lets the site owner remove any item
  } = options;
  const pubRoot = path.resolve(publicDir);
  let modelList = geminiModel ? [geminiModel] : null;

  // Any storage failure becomes one friendly message.
  async function safe(fn) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error("[storage]", e.message);
      throw new HttpError(503, "Online storage is not available right now. Please try again in a minute.");
    }
  }
  function visitorId(req) {
    const ip = String(req.headers["x-vercel-forwarded-for"] || req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
    return sha("visitor|" + ip).slice(0, 16);
  }
  // Takes one try-on from today's allowance. Returns a function that gives it back if the try-on fails.
  async function takeTryon(req) {
    const day = dayKey();
    const globalKey = `cap:t:${day}`;
    const visitorKey = `${globalKey}:${visitorId(req)}`;
    return safe(async () => {
      const g = await store.incr(globalKey, DAY_TTL);
      if (g > maxTryons) {
        await store.decr(globalKey);
        throw new HttpError(429, `Test limit reached for today (${maxTryons} try-ons shared by everyone). Please come back tomorrow.`);
      }
      const n = await store.incr(visitorKey, DAY_TTL);
      if (n > perVisitor) {
        await store.decr(visitorKey);
        await store.decr(globalKey);
        throw new HttpError(429, `Test limit reached: you have used your ${perVisitor} try-ons for today. Please come back tomorrow.`);
      }
      return { left: maxTryons - g, refund: () => Promise.all([store.decr(globalKey), store.decr(visitorKey)]).catch(() => {}) };
    });
  }
  function requireSharing() {
    if (!itemsEnabled) throw new HttpError(503, "Sharing by link is not switched on for this copy of the site yet.");
  }

  // Newest plain "flash" models first. If one is overloaded, describe() moves on to the next.
  async function pickModels() {
    if (modelList) return modelList;
    const versions = [];
    try {
      const r = await fetchImpl(`${geminiBaseUrl}/models?pageSize=1000`, {
        headers: { "x-goog-api-key": geminiApiKey },
        signal: AbortSignal.timeout(20000),
      });
      if (r.ok) {
        const data = await r.json();
        for (const m of data.models || []) {
          const hit = /^models\/gemini-(\d+(?:\.\d+)?)-flash$/.exec(m.name || "");
          const canGenerate = (m.supportedGenerationMethods || []).includes("generateContent");
          if (hit && canGenerate) versions.push(hit[1]);
        }
        versions.sort(newerFirst);
      }
    } catch {
      /* fall through to the default */
    }
    modelList = versions.slice(0, 3).map((v) => `gemini-${v}-flash`);
    if (!modelList.length) modelList = ["gemini-3.5-flash"];
    console.log(`Gemini models, in order: ${modelList.join(", ")}`);
    return modelList;
  }

  function geminiFail(status, body) {
    console.error(`[gemini] ${status} ${String(body).replace(/\s+/g, " ").slice(0, 200)}`);
    const fail = (message, tryNext = false) => Object.assign(new HttpError(502, message), { tryNext });
    if (status === 400 && /API key/i.test(body)) return fail("Google did not accept the Gemini key. Check GEMINI_API_KEY.");
    if (status === 401 || status === 403) {
      return fail("Google refused the Gemini request. Check the key and that it can use the Gemini API.");
    }
    if (status === 404) return fail("That Gemini model was not found. Set GEMINI_MODEL to a model your key can use.", true);
    if (status === 429) {
      return fail("Gemini is busy or the free limit was reached. Wait a minute, then try the description again.", true);
    }
    if (status >= 500) return fail("Gemini is very busy right now. Wait a few seconds, then press Try the description again.", true);
    return fail("Gemini could not write the description. Please try again.");
  }

  const tooSlow = () => new HttpError(504, "Gemini is taking too long to answer. Wait a moment, then press Try the description again.");
  async function postGemini(model, body, deadline) {
    const endpoint = `${geminiBaseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try {
        r = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": geminiApiKey },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(Math.max(100, Math.min(geminiTimeoutMs, deadline - Date.now()))),
        });
      } catch (e) {
        if (e && (e.name === "TimeoutError" || e.name === "AbortError")) throw Object.assign(tooSlow(), { tryNext: true });
        if (attempt === 0 && Date.now() < deadline) {
          await sleep(1500);
          continue;
        }
        throw Object.assign(new HttpError(502, "Could not reach Gemini. Check the connection and try again."), { tryNext: true });
      }
      if (r.ok) return r.json();
      const errText = await r.text().catch(() => "");
      if (attempt === 0 && (r.status === 500 || r.status === 503) && Date.now() < deadline) {
        await sleep(1500);
        continue;
      }
      const failure = geminiFail(r.status, errText);
      if (r.status === 400 && /thinking/i.test(errText)) failure.badThinking = true;
      throw failure;
    }
    throw new HttpError(502, "Gemini could not write the description. Please try again.");
  }

  // Newer Gemini models "think" before answering, which is slow. A short thinking budget is plenty for this job.
  const thinkingFor = (model) => {
    const v = parseFloat((/^gemini-(\d+(?:\.\d+)?)-flash$/.exec(model) || [])[1]);
    if (v >= 3) return { thinkingLevel: "low" };
    if (v >= 2.5) return { thinkingBudget: 0 };
    return null;
  };

  async function describe(garment, result, quality) {
    const models = await pickModels();
    const deadline = Date.now() + describeBudgetMs;
    const requestFor = (thinking) => ({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [
        {
          role: "user",
          parts: [
            {
              text:
                "Image 1 is the garment photo. Image 2 is the try-on picture. Describe the garment." +
                (qualityNotes(quality).length ? ` Automatic photo checks found: ${qualityNotes(quality).join(" ")}` : ""),
            },
            { inlineData: { mimeType: garment.mime, data: garment.buf.toString("base64") } },
            { inlineData: { mimeType: result.mime, data: result.buf.toString("base64") } },
          ],
        },
      ],
      generationConfig: { responseMimeType: "application/json", temperature: 0.2, ...(thinking ? { thinkingConfig: thinking } : {}) },
    });
    let data;
    let lastError;
    for (const model of models) {
      if (Date.now() >= deadline) break;
      const thinking = thinkingFor(model);
      for (const withThinking of thinking ? [true, false] : [false]) {
        try {
          data = await postGemini(model, requestFor(withThinking ? thinking : null), deadline);
          break;
        } catch (e) {
          lastError = e;
          if (e.badThinking && withThinking) continue; // this model does not accept the setting: ask again without it
          if (!e.tryNext) throw e;
          console.error(`[gemini] ${model} is not available right now, trying the next model`);
          break;
        }
      }
      if (data) break;
    }
    if (!data) throw lastError || tooSlow();
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) {
      console.error("[gemini] no candidate", JSON.stringify(data?.promptFeedback || {}).slice(0, 300));
      throw new HttpError(502, "Gemini could not describe this picture. Try different photos.");
    }
    const raw = parts.map((p) => p.text || "").join("").trim();
    const json = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let parsed;
    try {
      parsed = JSON.parse(json);
    } catch {
      console.error("[gemini] not JSON:", raw.slice(0, 200));
      throw new HttpError(502, "The description was not in a usable form. Please try again.");
    }
    return finishDescription(cleanDescription(parsed), quality);
  }

  // The garment is either sent with the request, or it is the seller's photo of a shared item.
  async function garmentFrom(body) {
    if (typeof body.itemId === "string" && !body.garment) {
      requireSharing();
      if (!ID_RE.test(body.itemId)) throw new HttpError(404, "That item is not available any more. Ask the seller for a new link.");
      const photo = await safe(() => store.get(`photo:${body.itemId}`));
      if (!photo) throw new HttpError(404, "That item is not available any more. Ask the seller for a new link.");
      return parseImage(photo, "The item photo");
    }
    return parseImage(body.garment, "The garment photo");
  }

  async function runTryon(req, body) {
    if (body.consent !== true) throw new HttpError(400, "Please confirm you agree before trying on.");
    const person = parseImage(body.person, "Your photo");
    const garment = await garmentFrom(body);
    const turn = await takeTryon(req);
    let charged = false;
    try {
      const [p, g] = await Promise.all([
        clothsy.images.upload(person.buf, { filename: "person", contentType: person.mime }),
        clothsy.images.upload(garment.buf, { filename: "garment", contentType: garment.mime }),
      ]);
      const tryon = await clothsy.tryons.run({
        person: { imageId: p.id },
        garment: { imageId: g.id },
        title: "InSight Fit",
        consent: true,
      });
      charged = true;
      const resultUrl = new URL(tryon.resultUrl);
      if (resultUrl.protocol !== "https:" && !allowHttpResults) throw new Error("Result URL is not https");
      const token = signResult(secret, resultUrl.href);
      return { id: token, imageUrl: `/api/result?t=${token}`, remaining: turn.left };
    } catch (e) {
      if (!charged && !(e instanceof TryOnTimeoutError)) await turn.refund();
      if (e instanceof HttpError) throw e;
      if (e instanceof ClothsyError) {
        console.error(`[clothsy] ${e.status || ""} ${e.code}: ${e.message}`);
        if (e.code === "PERSON_PHOTO_REJECTED") {
          throw new HttpError(422, "That photo of you could not be used. Use a clear, full-length photo of one adult, with nobody else in view.");
        }
        throw new HttpError(e.status === 429 ? 429 : 502, friendlyMessage(e));
      }
      console.error("[tryon]", e);
      throw new HttpError(502, "The try-on finished, but the picture could not be fetched. Please try again.");
    }
  }

  // Fetches a try-on picture from the address inside a signed token. Nobody can ask for any other address.
  async function fetchResult(token) {
    const target = openResult(secret, token);
    if (!target) throw new HttpError(404, "That try-on is no longer available. Please run it again.");
    let img;
    try {
      img = await fetchImpl(target, { signal: AbortSignal.timeout(30000) });
    } catch {
      throw new HttpError(502, "The try-on picture could not be fetched. Please try again.");
    }
    if (!img.ok) throw new HttpError(404, "That try-on is no longer available. Please run it again.");
    return img;
  }

  // ---- shared items: a seller saves one, a shopper opens it by link ----
  const cleanItem = (body) => {
    const item = text(body.item, 80);
    if (!item) throw new HttpError(400, "Add an item name.");
    const link = text(body.link, 300);
    if (link) {
      let u = null;
      try { u = new URL(link); } catch { /* not a link */ }
      if (!u || u.protocol !== "https:") throw new HttpError(400, "The payment link must start with https://");
    }
    const account = text(body.account, 40);
    if (account && !/^\d{6,24}$/.test(account.replace(/\s+/g, ""))) {
      throw new HttpError(400, "The account number should be digits only, between 6 and 24 of them.");
    }
    const whatsapp = text(body.whatsapp, 30).replace(/[\s\-().+]/g, "");
    if (whatsapp && !/^[1-9]\d{7,14}$/.test(whatsapp)) {
      throw new HttpError(400, "The WhatsApp number should start with the country code, for example 2348012345678, with no + sign or leading 0.");
    }
    return { item, price: text(body.price, 30), link, bank: text(body.bank, 60), holder: text(body.holder, 60), account, whatsapp };
  };
  const cleanPhoto = (value) => {
    const head = "data:image/jpeg;base64,";
    if (typeof value !== "string" || !value.startsWith(head) || value.length > PHOTO_CHARS_MAX) {
      throw new HttpError(400, "The item photo must be a JPEG that is not too large. Try a smaller photo.");
    }
    const buf = Buffer.from(value.slice(head.length), "base64");
    if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) throw new HttpError(400, "The item photo could not be read.");
    return value;
  };
  const cleanThumb = (value) => {
    const head = "data:image/jpeg;base64,";
    if (typeof value !== "string" || !value.startsWith(head) || value.length > THUMB_CHARS_MAX) throw new HttpError(400, "The small item picture is not valid.");
    const buf = Buffer.from(value.slice(head.length), "base64");
    if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) throw new HttpError(400, "The small item picture could not be read.");
    return value;
  };
  const gone = () => new HttpError(404, "This item link is not available any more. Ask the seller for a new one.");
  async function loadItem(id, allowBlocked = false) {
    const raw = await safe(() => store.get(`item:${id}`));
    if (!raw) throw gone();
    let rec;
    try {
      rec = JSON.parse(raw);
    } catch {
      throw gone();
    }
    if (rec.blocked && !allowBlocked) throw gone();
    return rec;
  }
  const isAdmin = (req) => {
    const given = String(req.headers["x-admin-code"] || "");
    return Boolean(adminCode && given && timingSafeEqual(Buffer.from(sha(given)), Buffer.from(sha(adminCode))));
  };
  function checkCode(req, rec) {
    const code = String(req.headers["x-edit-code"] || "");
    const a = Buffer.from(sha(code));
    const b = Buffer.from(rec.codeHash || "");
    if (!code || a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(403, "That edit code does not match this item.");
  }

  const listIt = async (id, created) => {
    await store.zadd(SHOP_KEY, created, id);
    await store.ztrim(SHOP_KEY, SHOP_MAX_LISTED);
  };

  // The public Shop: names, prices and small pictures only. Payment details are never in this list.
  async function shopRoute(res) {
    requireSharing();
    const items = await safe(async () => {
      const ids = (await store.zrevrange(SHOP_KEY, 0, SHOP_PAGE * 2 - 1)) || [];
      const raws = ids.length ? await store.mget(ids.map((id) => `item:${id}`)) : [];
      const out = [];
      for (let i = 0; i < ids.length; i++) {
        let r = null;
        try { r = raws[i] ? JSON.parse(raws[i]) : null; } catch { /* treated as gone */ }
        if (!r || r.blocked || !r.listed) {
          await store.zrem(SHOP_KEY, ids[i]); // expired, taken down or unlisted
          continue;
        }
        if (out.length < SHOP_PAGE) out.push({ id: ids[i], item: r.item, price: r.price, hasThumb: Boolean(r.hasThumb || r.hasPhoto) });
      }
      return out;
    });
    return sendJson(res, 200, { items });
  }

  async function itemsRoute(req, res, match) {
    requireSharing();
    const [, id, sub] = match;
    if (!id) {
      if (req.method !== "POST") throw new HttpError(405, "Not allowed");
      const body = await readJson(req, 1.5 * 1024 * 1024);
      const fields = cleanItem(body);
      const photo = body.photo ? cleanPhoto(body.photo) : "";
      const thumb = body.thumb ? cleanThumb(body.thumb) : "";
      const listed = body.listed === true;
      await safe(async () => {
        const day = dayKey();
        if ((await store.incr(`cap:i:${day}:${visitorId(req)}`, DAY_TTL)) > maxItemsPerVisitor) {
          throw new HttpError(429, "You have added a lot of items today. Please come back tomorrow.");
        }
        if ((await store.incr(`cap:i:${day}`, DAY_TTL)) > maxItemsPerDay) {
          throw new HttpError(429, "Too many items were added today. Please come back tomorrow.");
        }
      });
      const newId = b64u(randomBytes(8));
      const code = b64u(randomBytes(16));
      const created = Date.now();
      await safe(async () => {
        await store.set(`item:${newId}`, JSON.stringify({ ...fields, listed, hasPhoto: Boolean(photo), hasThumb: Boolean(thumb), codeHash: sha(code), created }), ITEM_TTL);
        if (photo) await store.set(`photo:${newId}`, photo, ITEM_TTL);
        if (thumb) await store.set(`thumb:${newId}`, thumb, ITEM_TTL);
        if (listed) await listIt(newId, created);
      });
      return sendJson(res, 201, { id: newId, editCode: code, days: 30 });
    }
    if (sub === "photo" || sub === "thumb") {
      if (req.method !== "GET") throw new HttpError(405, "Not allowed");
      await loadItem(id); // hides items that were taken down or have expired
      let photo = sub === "thumb" ? await safe(() => store.get(`thumb:${id}`)) : null;
      if (!photo) photo = await safe(() => store.get(`photo:${id}`));
      if (!photo) throw gone();
      const buf = Buffer.from(photo.slice("data:image/jpeg;base64,".length), "base64");
      res.writeHead(200, { "content-type": "image/jpeg", "content-length": buf.length, "cache-control": "public, max-age=300" });
      return res.end(buf);
    }
    if (sub === "report") {
      if (req.method !== "POST") throw new HttpError(405, "Not allowed");
      const rec = await loadItem(id);
      await readJson(req, 4096);
      await safe(async () => {
        if ((await store.incr(`rep:${id}:${visitorId(req)}`, ITEM_TTL)) !== 1) return; // one report per person counts
        if ((await store.incr(`reports:${id}`, ITEM_TTL)) >= REPORT_LIMIT) {
          await store.set(`item:${id}`, JSON.stringify({ ...rec, blocked: true }), ITEM_TTL);
          await store.zrem(SHOP_KEY, id);
        }
      });
      return sendJson(res, 200, { ok: true });
    }
    const rec = await loadItem(id, req.method === "DELETE" && isAdmin(req));
    if (req.method === "GET") {
      const { item, price, link, bank, holder, account, whatsapp, hasPhoto, listed } = rec;
      return sendJson(res, 200, { id, item, price, link, bank, holder, account, whatsapp: whatsapp || "", hasPhoto: Boolean(hasPhoto), listed: Boolean(listed) });
    }
    if (req.method === "PUT") {
      checkCode(req, rec);
      const body = await readJson(req, 1.5 * 1024 * 1024);
      const fields = cleanItem(body);
      let hasPhoto = Boolean(rec.hasPhoto);
      let hasThumb = Boolean(rec.hasThumb);
      const listed = "listed" in body ? body.listed === true : Boolean(rec.listed);
      await safe(async () => {
        if ("photo" in body) {
          if (body.photo) {
            await store.set(`photo:${id}`, cleanPhoto(body.photo), ITEM_TTL);
            hasPhoto = true;
          } else {
            await store.del(`photo:${id}`);
            hasPhoto = false;
            if (!("thumb" in body)) {
              await store.del(`thumb:${id}`);
              hasThumb = false;
            }
          }
        } else if (hasPhoto) {
          await store.expire(`photo:${id}`, ITEM_TTL);
        }
        if ("thumb" in body) {
          if (body.thumb) {
            await store.set(`thumb:${id}`, cleanThumb(body.thumb), ITEM_TTL);
            hasThumb = true;
          } else {
            await store.del(`thumb:${id}`);
            hasThumb = false;
          }
        } else if (hasThumb) {
          await store.expire(`thumb:${id}`, ITEM_TTL);
        }
        await store.set(`item:${id}`, JSON.stringify({ ...rec, ...fields, listed, hasPhoto, hasThumb }), ITEM_TTL);
        if (listed) await listIt(id, rec.created || Date.now());
        else await store.zrem(SHOP_KEY, id);
      });
      return sendJson(res, 200, { id, days: 30 });
    }
    if (req.method === "DELETE") {
      if (!isAdmin(req)) checkCode(req, rec);
      await safe(async () => {
        await store.del(`item:${id}`);
        await store.del(`photo:${id}`);
        await store.del(`thumb:${id}`);
        await store.zrem(SHOP_KEY, id);
      });
      return sendJson(res, 200, { ok: true });
    }
    throw new HttpError(405, "Not allowed");
  }

  async function serveStatic(res, pathname) {
    if (/^\/i\/[A-Za-z0-9_-]{6,32}\/?$/.test(pathname)) pathname = "/try"; // a seller's link opens the fitting room
    let rel;
    try {
      rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
    } catch {
      throw new HttpError(404, "Not found");
    }
    if (!path.extname(rel)) rel += ".html"; // clean addresses: /try serves try.html
    const file = path.resolve(pubRoot, rel);
    const type = MIME[path.extname(file)];
    if (!file.startsWith(pubRoot + path.sep) || !type) throw new HttpError(404, "Not found");
    let data;
    try {
      data = await readFile(file);
    } catch {
      if (path.extname(file) === ".html") {
        try {
          const page = await readFile(path.join(pubRoot, "404.html"));
          res.writeHead(404, { "content-type": MIME[".html"], "content-length": page.length });
          return res.end(page);
        } catch {
          /* fall through */
        }
      }
      throw new HttpError(404, "Not found");
    }
    res.writeHead(200, { "content-type": type, "content-length": data.length });
    res.end(data);
  }

  async function handle(req, res) {
    const host = req.headers.host || "";
    if (!trustHost && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw new HttpError(403, "Forbidden");
    const proto = trustHost ? String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim() : "http";
    const url = new URL(req.url, `${proto}://${host}`);
    const changes = req.method !== "GET" && req.method !== "HEAD";
    if (changes) {
      const origin = req.headers.origin;
      if (origin && origin !== `${proto}://${host}`) throw new HttpError(403, "Forbidden");
      if (req.method !== "DELETE" && !(req.headers["content-type"] || "").startsWith("application/json")) {
        throw new HttpError(415, "Send JSON.");
      }
    }
    const post = req.method === "POST";
    if (req.method === "GET" && url.pathname === "/api/status") {
      const day = dayKey();
      const usedToday = await safe(async () => Number((await store.get(`cap:t:${day}`)) || 0));
      return sendJson(res, 200, { remaining: Math.max(0, maxTryons - usedToday), max: maxTryons, sharing: itemsEnabled });
    }
    if (req.method === "GET" && url.pathname === "/api/result") {
      const img = await fetchResult(url.searchParams.get("t"));
      const type = (img.headers.get("content-type") || "image/jpeg").split(";")[0];
      if (!type.startsWith("image/")) throw new HttpError(502, "The try-on picture could not be fetched. Please try again.");
      res.writeHead(200, { "content-type": type, "cache-control": "private, max-age=3600" });
      let size = 0;
      for await (const chunk of img.body) {
        size += chunk.length;
        if (size > RESULT_LIMIT) return res.destroy();
        res.write(chunk);
      }
      return res.end();
    }
    if (req.method === "GET" && url.pathname === "/api/shop") return shopRoute(res);
    const items = /^\/api\/items(?:\/([A-Za-z0-9_-]{6,32}))?(?:\/(photo|thumb|report))?$/.exec(url.pathname);
    if (items) return itemsRoute(req, res, items);
    if (post && url.pathname === "/api/tryon") {
      return sendJson(res, 200, await runTryon(req, await readJson(req)));
    }
    if (post && url.pathname === "/api/describe") {
      const body = await readJson(req);
      const garment = await garmentFrom(body);
      const img = await fetchResult(body.resultId);
      const buf = Buffer.from(await img.arrayBuffer());
      if (buf.length > RESULT_LIMIT) throw new HttpError(502, "The try-on picture is too large to describe.");
      const mime = (img.headers.get("content-type") || "image/jpeg").split(";")[0];
      return sendJson(res, 200, await describe(garment, { buf, mime }, cleanQuality(body.quality)));
    }
    if (req.method === "GET") return serveStatic(res, url.pathname);
    throw new HttpError(405, "Not allowed");
  }

  const onRequest = (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader(
      "content-security-policy",
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    handle(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (!(e instanceof HttpError)) console.error(e);
      if (res.headersSent) return res.end();
      res.setHeader("connection", "close");
      req.resume();
      sendJson(res, status, { error: e instanceof HttpError ? e.message : "Something went wrong on the server." });
    });
  };
  const server = http.createServer(onRequest);
  server.handle = onRequest; // Vercel calls this directly
  return server;
}

const ID_RE = /^[A-Za-z0-9_-]{6,32}$/;

// Settings from environment variables, for running on your computer and on Vercel.
export function optionsFromEnv(env = process.env) {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  const hosted = Boolean(env.VERCEL);
  const connected = Boolean(url && token);
  return {
    clothsy: new Clothsy({ apiKey: env.CLOTHSY_API_KEY, baseUrl: env.CLOTHSY_BASE_URL || undefined }),
    geminiApiKey: env.GEMINI_API_KEY,
    geminiModel: env.GEMINI_MODEL || "",
    maxTryons: Number(env.MAX_TRYONS) || (hosted ? 12 : 10),
    perVisitor: Number(env.VISITOR_TRYONS) || 4,
    store: connected ? upstashStore({ url, token }) : memoryStore(),
    itemsEnabled: connected || !hosted, // on Vercel, sharing needs the database
    trustHost: hosted,
    adminCode: env.ADMIN_CODE || "",
    secret: createHash("sha256").update("insight-fit-result|" + (env.CLOTHSY_API_KEY || "")).digest(),
  };
}

// Start the server only when this file is run directly.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.loadEnvFile();
  } catch {
    /* no .env file, that is fine */
  }
  const missing = ["CLOTHSY_API_KEY", "GEMINI_API_KEY"].filter((k) => !process.env[k]);
  if (missing.length) {
    console.error(`Missing: ${missing.join(", ")}`);
    console.error('Set each one first, for example:  read -s -p "Gemini key: " GEMINI_API_KEY; echo; export GEMINI_API_KEY');
    process.exit(1);
  }
  const port = Number(process.env.PORT) || 3000;
  const app = createApp(optionsFromEnv());
  app.listen(port, "127.0.0.1", () => {
    console.log(`InSight Fit is running. Open http://localhost:${port} in your browser.`);
    console.log("Press Ctrl+C to stop.");
  });
}
