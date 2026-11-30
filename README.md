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

`local-claude.js` is a small data layer. Everything is stored in this browser's `localStorage` under the key `finlog.db.v1`:

- Data is per browser and per device. It is not shared between people or synced between devices.
- Clearing site data deletes it. Photos are resized and stored as data URLs, so the browser's storage limit (about 5 MB) applies.
- AI photo identification and pairing advice need the Claude runtime and are hidden on a standalone site.

The same `index.html` also runs as a Claude artifact. There `window.claude` provides a shared database, people and AI, and `local-claude.js` does nothing.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The whole app: markup, styles and script |
| `local-claude.js` | Browser-only database and user stand-in |
| `favicon.svg` | Pixel fish icon |
| `vercel.json` | Clean URLs and basic security headers |
