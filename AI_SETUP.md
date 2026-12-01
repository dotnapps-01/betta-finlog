# Turn on photo identification and pairing advice (Google Gemini, free tier)

Inside Claude the app has AI built in. On your own Vercel site it needs a Google Gemini key. The key is kept on the server in `api/ai.js` and is never sent to the browser.

Until the key is added, the AI buttons stay hidden: **Add from photo**, **Photo ID**, **Identify from photo**, **Analyze photo** and **Pairing advice**.

## Steps

1. Open https://aistudio.google.com/apikey, sign in, and click **Create API key**. Choose the free tier. No card is needed. Copy the key.
2. Open your project in Vercel, then **Settings > Environment Variables**.
3. Add a variable named `GEMINI_API_KEY` and paste the key as its value. Tick **Production** and **Preview**, then save.
4. Open **Deployments**, click the three dots on the latest deployment, and choose **Redeploy**. New variables only apply to new deployments.
5. Open the site, hard refresh, and sign in. The AI buttons appear.

## Optional settings (Vercel environment variables)

| Name | Default | What it does |
| --- | --- | --- |
| `GEMINI_MODEL` | tries `gemini-2.5-flash`, then `gemini-2.0-flash`, then `gemini-flash-latest` | Pin a specific model if Google retires one |
| `AI_LIMIT_PER_HOUR` | `20` | Requests each signed-in person may make per hour |
| `FIREBASE_API_KEY` | the web key already in `firebase-config.js` | Used only to check that the caller is signed in |

## Good to know

- Only signed-in household members can use it, and each person is limited per hour. Anyone without a valid sign-in token gets a 401.
- Photos are resized in the browser (up to 1280 px) and sent to Google for analysis. On Google's free tier, content you send may be used to improve Google's products, so avoid photos that show people or private details. Paid usage turns that off.
- The free tier has daily limits. If you hit them, the site says the AI service is busy and the rest of the app keeps working.
- Estimates of sex, age and health from one photo are only a guide, as the app says on the result screen.

## Optional fallback: Groq

Gemini's free tier is sometimes busy or out of quota. If you add a Groq key, the server tries Gemini first and
quietly falls back to Groq's vision models.

1. Create a key at https://console.groq.com/keys
2. In Vercel: Settings, Environment Variables, add `GROQ_API_KEY`, then redeploy.
3. Open `/api/ai?test=1` to see the result for every model from both providers.

`GROQ_MODEL` can put a different Groq model first. Either key alone is enough to enable AI.
