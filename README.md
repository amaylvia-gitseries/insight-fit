# InSight Fit

A virtual fitting room for people who are blind, have low vision or are colour-blind.
Built for HackTheFashion Global'26, track "Fashion for Everyone", on the Clothsy AI try-on API.

A shopper adds a photo of themselves and a garment. Clothsy AI shows the garment on them. Google Gemini then
describes the look in plain words (colours, length, neckline), warns about colour pairs that colour-blind people
often mix up, and says "not sure" when the photos are too dark or blurry. Everything can be read aloud, with
Pause, Resume and Stop. Sellers and tailors can share one link for an item, so a shopper opens it, sees the item,
tries it on and pays the seller directly. The app never handles money.

## Pages

- `/` home, `/shop` the public Shop, `/try` fitting room, `/sellers` seller setup, `/about` accessibility and privacy
- `/i/<id>` a seller's shared item, opened by a shopper

## Run it on your own computer

```
npm install
export CLOTHSY_API_KEY=...   # never commit keys
export GEMINI_API_KEY=...
node server.mjs              # then open http://127.0.0.1:3000
```

Locally, shared items are kept in memory and disappear when the server stops.

## Put it online with Vercel

1. Push this folder to a GitHub repository and import it in Vercel (framework preset: Other, no build command).
2. In Vercel, open Storage (or the Marketplace) and add an Upstash Redis database to the project.
   Vercel then adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` by itself.
3. In Settings, Environment Variables, add `CLOTHSY_API_KEY` and `GEMINI_API_KEY`.
4. Redeploy.

Optional settings: `MAX_TRYONS` (try-ons per day for everyone, default 12 on Vercel), `VISITOR_TRYONS`
(per visitor per day, default 4), `GEMINI_MODEL` (to force one Gemini model), and `ADMIN_CODE` (a long
private phrase that lets you remove any item, see below).

## The public Shop

A seller ticks "List this item on the public Shop page" when saving. The Shop page then shows the item name,
price and a small picture to everyone. Payment details are shown only on the item's own page (`/i/<id>`).
Unticking the box takes the item off the Shop but keeps its private link working. Listed items are shown
newest first, and items expire after 30 days.

Anyone can press "Report this item". Three different people reporting an item takes it down. To remove an item
yourself, set `ADMIN_CODE` in Vercel and run:

```
curl -X DELETE -H "x-admin-code: YOUR_ADMIN_CODE" https://YOUR-SITE.vercel.app/api/items/ITEM_ID
```

## How it is built

- Plain HTML, CSS and JavaScript pages in `public/`, with no framework and no inline scripts or styles (strict CSP).
- `server.mjs` is one small Node server. `api/index.js` runs the same server as a Vercel function.
- API keys stay on the server. A seller's item (name, price, payment details, one photo) is stored for 30 days
  only when the seller presses Save, and only a hash of the seller's private edit code is kept.
  Shoppers' photos are never stored by this app.
- Daily limits protect the Clothsy credits: a shared daily allowance and a smaller one per visitor.
- Type: Atkinson Hyperlegible Next and Newsreader (SIL Open Font License, files in `public/fonts`).

## Accessibility

Large text, high contrast, a light/dark/match-my-device theme, keyboard and screen-reader support, and read-aloud.
Automated axe checks pass on every page in all display modes. It has not been tested with real screen-reader users yet.

## Licence

MIT. See `LICENSE`.
