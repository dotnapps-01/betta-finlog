# Add the shared database (Firebase, free plan)

Betta Finlog can sync through Cloud Firestore on Firebase's free Spark plan. No credit card is needed. People sign in with email and password or Google, and everyone in the same **household** shares the same fish, logs, photos and breeding data.

Until `firebase-config.js` is filled in, the site keeps running in browser-only mode.

## 1. Create the Firebase project

1. Go to https://console.firebase.google.com and choose **Add project**. Skip Google Analytics.
2. In **Project settings > General**, under **Your apps**, add a **Web** app (the `</>` icon). Skip Firebase Hosting.
3. Copy the `firebaseConfig` values it shows you: `apiKey`, `authDomain`, `projectId`, `appId`.

## 2. Turn on sign-in

1. Open **Build > Authentication > Get started**.
2. Under **Sign-in method**, enable **Email/Password**. Enable **Google** too if you want the Google button (pick a support email).
3. Under **Settings > Authorized domains**, add your site's domain, for example `betta-finlog.vercel.app`. Vercel preview addresses need adding too if you want to sign in on them.

## 3. Create the database and publish the rules

1. Open **Build > Firestore Database > Create database**. Choose **Production mode** and a region close to you.
2. Open the **Rules** tab, replace everything with the contents of `firestore.rules` from this repository, and click **Publish**.

The rules only let signed-in people read or write a household they belong to. Joining needs a valid invite code.

## 4. Add the config to the site

Edit `firebase-config.js`:

```js
window.FINLOG_FIREBASE = {
  apiKey: "AIza...",
  authDomain: "your-project.firebaseapp.com",
  projectId: "your-project",
  appId: "1:1234567890:web:abcdef"
};
```

These values are not secrets. The rules protect your data. Commit and push, and Vercel redeploys.

## 5. First sign-in

1. Open the site and choose **Create an account**.
2. Choose **Create household**. If this browser already holds data from browser-only mode, leave **Import the data saved in this browser** ticked.
3. Open **More** (on a phone) or **Account** (on a larger screen) to find the household's **invite code**.
4. Other people create their own account, choose **Join with an invite code**, and enter that code.

## Good to know

- The free Spark plan includes 1 GiB of storage and about 50,000 reads and 20,000 writes per day, which is plenty for a household.
- Photos are stored inside the database as small images, so a lot of photos use storage faster than text entries do.
- Anyone who has the invite code and an account can join, so share it only with people you trust. Members can see and edit everything in the household.
- AI photo identification and pairing advice need the Claude app and stay hidden on this site.
