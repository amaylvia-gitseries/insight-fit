// Vercel entry point. Every /api/... address is sent here (see vercel.json).
import { createApp, optionsFromEnv } from "../server.mjs";

let app = null;
let missing = [];

function start() {
  if (app || missing.length) return;
  missing = ["CLOTHSY_API_KEY", "GEMINI_API_KEY"].filter((k) => !process.env[k]);
  if (missing.length) {
    console.error(`Missing settings: ${missing.join(", ")}. Add them in Vercel under Settings, Environment Variables, then redeploy.`);
    return;
  }
  app = createApp(optionsFromEnv());
}

export default function handler(req, res) {
  start();
  if (!app) {
    res.statusCode = 503;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "This site is not fully set up yet. The owner still needs to add the API keys in Vercel." }));
    return;
  }
  return app.handle(req, res);
}
