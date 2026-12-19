# InSight Fit

A virtual fitting room you can use without sight.

InSight Fit shows a garment on you, then describes it in plain spoken words: the colours, the length, the neckline. It warns you when two colours may look alike to people with colour blindness. When the photos are too dark or blurry to be sure, it says "not sure" instead of guessing.

Built for HackTheFashion Global'26, track **Fashion for Everyone**, on the Clothsy AI virtual try-on API.

- **Live demo:** https://insight-fit.vercel.app
- **Devpost project:** https://devpost.com/software/insight-fit
- **Demo video:** https://youtu.be/ff4NYOf1AEE?si=d_afx8uEsKW8guas
- **Code:** https://github.com/amaylvia-gitseries/insight-fit

## Judge quick start

No login is needed.

1. Open the live demo and go to **Fitting room** (`/try`).
2. Add a clear photo of yourself (step 1), then a photo of a garment on its own (step 2).
3. Tick the consent box and press **Try it on** (step 3). When the description appears, press **Read aloud**. Tap the try-on picture to see it larger and zoom in.

Good to know:

- Please use a photo of yourself. The app is for adults trying clothes on themselves.
- To protect the Clothsy credits, the site allows 12 try-ons per day in total and 4 per visitor. If you hit a limit, the app says so in plain words.
- Want to see the seller side? Open **For sellers** (`/sellers`), fill in an item, press **Save details**, and open the link it gives you. The **Shop** page lists items that sellers choose to list.

## The problem

Online clothes shopping is built around looking. Product photos, model shots and size charts all assume you can see them. For shoppers who are blind, have low vision or are colour-blind, the questions that matter are usually the ones the page does not answer: What colour is this, really? Where does it end on me? Will these two colours be hard to tell apart?

This is a large group. The World Health Organization says [at least 2.2 billion people have a near or distance vision impairment](https://www.who.int/news-room/fact-sheets/detail/blindness-and-visual-impairment), and Colour Blind Awareness says colour blindness [affects about 1 in 12 men and 1 in 200 women](https://www.colourblindawareness.org/colour-blindness/).

Virtual try-on tools show the result as a picture and stop there. InSight Fit turns that picture into words, and is honest about how sure it is.

**Why it fits the track.** Fashion for Everyone asks for builds "for people fashion often overlooks". Shoppers who cannot rely on pictures are exactly that group.

## What it does

- **Try-on.** The shopper adds a photo of themselves and a photo of a garment, one step at a time. Clothsy AI makes the try-on picture. Tapping the picture opens it full size, with Zoom in and Zoom out.
- **Plain-words description.** Google Gemini looks at the garment photo and the try-on picture and writes a short description meant to be heard: colours, pattern, neckline, sleeves, length, small details. Colours come from the garment's own photo, because a try-on can shift them. Length and fit come from the try-on picture.
- **Colour-blind check.** The app checks the colours in the description against a list of pairs that people with red-green or blue-yellow colour blindness often mix up, and warns about them. A big light-versus-dark difference is treated as easy to tell apart, so it does not trigger a warning.
- **Honest about doubt.** Each photo is checked in the browser for darkness, brightness, blur and size. Poor photos lower the confidence level, mark the affected details as "not sure", and add a one-line caution.
- **Read aloud.** The whole result can be read with Read aloud, Pause, Resume and Stop. The same goes for the photo tips and a seller's price and payment details. The photo tips are read aloud before the shopper uploads anything.
- **Seller links, a public Shop and a way to ask.** A seller or tailor saves an item and shares one link, or lists it on the public Shop page. The shopper opens it, sees the item, tries it on, and pays the seller directly. If the seller added a WhatsApp number, a **Message the seller on WhatsApp** button opens a chat with the message already written. InSight Fit never handles money.

## How it uses the Clothsy API

Every try-on goes through the `clothsy-ai` SDK, on the server only. The key never reaches the browser.

- `images.upload` sends the shopper's photo and the garment photo. For a seller's item, the garment is the seller's own saved photo, so the shopper only adds a picture of themselves.
- `tryons.run` makes the try-on, with `consent: true` and a title. Consent is a required tick-box in the app and the server refuses a try-on without it.
- The try-on picture is not handed to the browser as a raw Clothsy link. The server wraps it in a signed token that expires after 23 hours and streams the picture itself.
- Clothsy errors are turned into plain messages. If a photo is rejected, the shopper is told to try a clearer one. The app's own daily counter is given back when a try-on fails.
- Photos are shrunk to JPEGs under 1.5 MB in the browser, well inside Clothsy's 4 MB limit. The in-browser quality check helps shoppers fix a dark or blurry photo before it uses a credit.
- A shared daily cap and a per-visitor cap protect the credits.

## How it works

```mermaid
flowchart LR
  A[Shopper photo + garment photo] --> B[Browser: shrink, strip metadata, check quality]
  B --> C[Server: /api/tryon]
  C --> D[Clothsy AI try-on]
  D --> E[Signed result token]
  E --> F[Server: /api/describe]
  B -. quality notes .-> F
  F --> G[Gemini: description as JSON]
  G --> H[Server checks: colour clashes, confidence, unsure fields]
  H --> I[Screen reader friendly result + read aloud]
```

A few decisions worth knowing about:

- **The model does not get the last word.** Gemini returns structured JSON. The server cleans every field, then does the colour-clash check itself with fixed rules, so the warnings are consistent and do not depend on the model's mood.
- **Rules for the describer.** The prompt tells Gemini never to comment on a person's body, skin, face, weight or age, never to say whether a garment is flattering, and never to guess things it cannot see, such as fabric, brand, size or price.
- **Quality lowers confidence.** One photo problem caps confidence at "medium". Two or more cap it at "low". Dark or bright garment photos mark colours as unsure. Blurry or small ones mark the pattern as unsure.
- **Model fallback and a time limit.** The server finds the newest plain Gemini "flash" models available to the key and tries the next one if a model is busy or slow. A short thinking budget keeps answers fast, and a description that takes too long ends with a clear message and a retry button instead of hanging.
- **No server memory for results.** A try-on result is handed to the browser as an HMAC-signed token, so the server does not need to remember anything between requests.

## For sellers and tailors

On `/sellers`, a seller adds an item name, price, payment details, an optional WhatsApp number and one photo, then presses **Save details**. They get a link (`/i/<id>`) to share, and a private edit code (only a hash of it is stored).

- Shoppers who open the link see the item and go straight to the fitting room with the garment already loaded.
- A seller can tick **List this item on the public Shop page**. The Shop shows name, price and a small picture. Payment details and the WhatsApp number appear only on the item's own page.
- Items expire after 30 days. Stopping sharing deletes the item. Anyone can report an item, and three different reporters take it down.

## Built with

- Clothsy AI (`clothsy-ai` SDK) for the virtual try-on
- Google Gemini (Gemini API, `generateContent` with image input) for descriptions
- Node.js, one small server in `server.mjs`, with no web framework
- Vercel (the same server runs as a function in `api/index.js`)
- Upstash Redis for seller items, the Shop list and daily limits
- Plain HTML, CSS and JavaScript in `public/`, with no front-end framework
- Web Speech API (`speechSynthesis`) for read aloud
- Fonts: Atkinson Hyperlegible Next and Newsreader (SIL Open Font License, in `public/fonts`)

## Project layout

```text
public/          the site: pages, css, fonts and js
  try.html       3-step fitting room
  shop.html      public Shop
  sellers.html   seller setup
  about.html     accessibility and privacy
  js/tryon.js    photo checks, try-on flow, read aloud
server.mjs       API, storage, limits, Gemini and Clothsy calls
api/index.js     Vercel entry point
tryon.mjs        tiny script to test the Clothsy API on its own
vercel.json      routes and security headers
```

## Run it on your own computer

You need Node.js 20.12 or newer.

```bash
npm install
```

Create a `.env` file (it is git-ignored):

```text
CLOTHSY_API_KEY=your-clothsy-key
GEMINI_API_KEY=your-gemini-key
```

Then:

```bash
npm start
```

Open http://127.0.0.1:3000. Locally, shared items live in memory and disappear when the server stops.

To test the Clothsy API on its own, put `shopper.jpg` and `garment.jpg` next to `tryon.mjs` and run `node tryon.mjs`.

## Deploy on Vercel

1. Push this repo to GitHub and import it in Vercel (framework preset **Other**, no build command).
2. In **Storage**, add an Upstash Redis database. Vercel adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
3. In **Settings > Environment Variables**, add `CLOTHSY_API_KEY` and `GEMINI_API_KEY`. Never put keys in the code or in this repo.
4. Redeploy.
5. Share the production domain from **Settings > Domains**, not the long address of a single deployment. Open it in a private window to check it loads without a login.

If a key is missing, the site answers with a clear "not fully set up yet" message instead of crashing.

## Settings

| Variable | What it does | Default |
| --- | --- | --- |
| `CLOTHSY_API_KEY` | Clothsy AI key (required) | none |
| `GEMINI_API_KEY` | Gemini key (required) | none |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis (also read as `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`). Needed for sharing on Vercel | none |
| `MAX_TRYONS` | Try-ons per day for everyone | 12 on Vercel, 10 locally |
| `VISITOR_TRYONS` | Try-ons per day per visitor | 4 |
| `GEMINI_MODEL` | Force one Gemini model | newest "flash" available |
| `ADMIN_CODE` | A long private phrase that lets you remove any item | off |
| `CLOTHSY_BASE_URL` | Point at a different Clothsy API address | Clothsy default |
| `PORT` | Port for the local server | 3000 |

To remove an item yourself:

```bash
curl -X DELETE -H "x-admin-code: YOUR_ADMIN_CODE" https://YOUR-SITE.vercel.app/api/items/ITEM_ID
```

## API

| Route | Purpose |
| --- | --- |
| `POST /api/tryon` | Runs the Clothsy try-on. Needs the shopper's consent flag. |
| `POST /api/describe` | Writes the description for a try-on result. |
| `GET /api/result?t=<token>` | Streams the try-on picture through the server using a signed token. |
| `GET /api/status` | Try-ons left today, and whether sharing is on. |
| `GET /api/shop` | Listed items, newest first. |
| `/api/items` (+ `/:id`, `/photo`, `/thumb`, `/report`) | Create, read, update, delete and report seller items. |

## Privacy and safety

- **Consent and adults only.** The app asks every shopper to confirm they are 18 or older and are the person in the photo. It is meant for photos of yourself. Do not use photos of other people or of children.
- Shoppers' photos are never stored by this app. They are held in memory while a try-on runs.
- Photos are shrunk in the browser before sending, which also removes hidden details such as location.
- The photos are sent to Clothsy AI (try-on) and Google Gemini (description). Clothsy keeps the try-on picture at a web address for 24 hours.
- The test version uses a free Gemini key. Under Google's free-tier terms, Google may use what is sent to improve its products, so only use photos of yourself.
- A seller's item (name, price, payment details, WhatsApp number, one photo) is stored for 30 days, and only when the seller presses Save.
- If a shopper presses **Message the seller on WhatsApp**, the message includes a link to their try-on picture. The link stops working after about a day.
- API keys stay on the server. The browser never sees them.
- Strict security headers: a tight Content Security Policy (no inline scripts or styles), nosniff, no referrer, and no framing. State-changing requests must come from the site's own origin.
- InSight Fit never handles payments. Shoppers pay the seller directly.

## Accessibility

Built in:

- Read aloud with Pause, Resume and Stop
- Screen-reader labels on every control, headings in order, and a short announcement when a description is ready
- Focus moves to the new step's heading each time the fitting room changes step, and the phone's Back button moves between steps
- Larger text and high-contrast mode, plus light, dark and match-my-device themes, all remembered on the device
- A skip link, full keyboard use, and a one-step-at-a-time fitting room
- A full-size viewer for the try-on picture, with Zoom in and Zoom out
- Colours named in everyday words, never hex codes
- A legible type choice made by the Braille Institute (Atkinson Hyperlegible Next)

## Tests

Tested so far: automated axe checks found no contrast, label or structure errors on any page in light, dark and high-contrast modes. We aim for WCAG 2.2 AA.

User testing so far: a few people have tried InSight Fit as first-time users. None of them are blind, low-vision or colour-blind, so this tells us the steps are clear, not that the descriptions work for the people it is built for.

What testing changed: testers could not zoom in on the try-on picture, so we added a full-size viewer with a zoom button. They also found the description slow to appear, so we made it load faster.

Not tested yet: sessions with screen reader users and with people who are blind, low-vision or colour-blind. That is the next step, and we say so on the site's accessibility page.

## Limits, honestly

- The try-on is a style preview, not a fit guarantee. It does not measure size. Confirm size with the seller.
- Colours are judged from photos and can shift with lighting.
- The description is written by an AI and can be wrong. When it is unsure, it says so.
- The colour-clash list is a general guide, not a medical test.
- Daily limits apply because this is a hackathon build on free and trial credits.
- Descriptions are in English only for now.

## What is next

- Test with blind, low-vision and colour-blind shoppers and change what they tell us to change.
- More languages for descriptions and read aloud.
- Let sellers add a text description that shoppers hear before they upload anything.
- Compare two garments by voice.

## Credits and licence

Virtual try-on by Clothsy AI. Descriptions by Google Gemini. Fonts by the Braille Institute (Atkinson Hyperlegible Next) and Production Type (Newsreader), under the SIL Open Font License.

Made by Ama (@AmaYlvia) for HackTheFashion Global'26.

MIT licence. See [LICENSE](LICENSE).
