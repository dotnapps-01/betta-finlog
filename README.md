# Betta Finlog

A care log, health tracker, breeding planner and pixel-art tank for your betta fish. It is a static site with no build step.

## Features

- **Home:** needs-attention list across all fish, fish cards with pixel portraits, weekly activity, tip of the day.
- **Tank:** a live pixel tank in natural colours, with a bento dashboard for feeding, water changes, temperature, water quality, streaks and profile.
- **Log:** feedings, water changes, water tests and notes, grouped by day.
- **Health:** photo timeline with growth chart, water-trend charts, symptom checker.
- **Breeding:** projects with stage tips, timeline, fry feeding schedule with reminders, and weekly fry survival.
- **Guide:** care basics and breeding basics.
- Light, dark and auto themes, °F/°C, a bottom navigation bar with a central add button on phones, and a pixel preloader.

## Run it locally

```bash
python3 -m http.server 8000
```

Open http://localhost:8000. Any static file server works.

## Deploy to Vercel

There is nothing to build. Either import the GitHub repository at https://vercel.com/new (framework preset "Other", no build command, no output directory), or use the CLI:

```bash
npx vercel
npx vercel --prod
```

## Where the data lives

There are two modes, chosen by `firebase-config.js`.

**Browser-only (default).** While the config is empty, `local-claude.js` stores everything in this browser's `localStorage` under `finlog.db.v1`. Data is per browser and per device, clearing site data deletes it, and photos count against the browser's storage limit (about 5 MB).

**Shared database.** Fill in `firebase-config.js` and follow [FIREBASE_SETUP.md](FIREBASE_SETUP.md). `cloud-claude.js` then adds sign-in, households with invite codes, and Cloud Firestore storage, so several people and devices share one set of data. The security rules are in `firestore.rules`.

AI photo identification and pairing advice need the Claude runtime and are hidden in both modes. The same `index.html` also runs as a Claude artifact, where `window.claude` provides a shared database, people and AI, and the two data-layer scripts do nothing.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The whole app: markup, styles and script |
| `firebase-config.js` | Your Firebase web config (empty means browser-only mode) |
| `cloud-claude.js` | Firebase sign-in, households and Firestore data layer |
| `local-claude.js` | Browser-only data layer |
| `firestore.rules` | Firestore security rules to publish in the Firebase console |
| `FIREBASE_SETUP.md` | Step-by-step database setup |
| `favicon.svg` | Pixel fish icon |
| `vercel.json` | Clean URLs and basic security headers |
