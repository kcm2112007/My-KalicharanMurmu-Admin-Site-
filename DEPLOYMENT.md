# Deployment & External Firebase / Google Auth Setup Guide

This digital identity platform combines static HTML5, CSS3, and Vanilla ES Modules (`index.html`, `memories/`, `journal/`, `admin/`) with Firebase Authentication (Google Sign-In), hardened Cloud Firestore (`firestore.rules`), Formspree contact submissions (`https://formspree.io/f/mvkodere`), and server-side token/session enforcement (`server.ts` locally or `functions/index.js` on Firebase Cloud Functions).

---

## 1. Firebase Console Setup (Required for Google Login)

1. Open [Firebase Console](https://console.firebase.google.com) and select project `gen-lang-client-0115010363`.
2. Go to **Authentication -> Sign-in method -> Add new provider -> Google**.
3. Toggle **Enable**, set your support email, and click **Save**.
4. Under **Authentication -> Settings -> Authorized domains**, add every origin where you host `/admin/`:
   - `localhost` (enabled by default)
   - Your preview origin URL (e.g. your AI Studio Cloud Run domain)
   - `YOUR_USERNAME.github.io` (when deploying to GitHub Pages)
   - Any custom domain

---

## 2. Setting the Authorized Administrator Google Account

1. **Server / Cloud Functions Environment Variable:**
   - Set `ADMIN_EMAIL` to your exact verified Google email address (for multiple allowed admins, separate with commas).
   - For local/Node deployment (`server.ts`), configure `ADMIN_EMAIL` and `ALLOWED_ORIGIN` as environment secrets (never commit `.env`).
   - For Firebase Cloud Functions (`functions/index.js`), deploy with:
     ```bash
     firebase deploy --only functions,firestore:rules
     ```
     and configure the `ADMIN_EMAIL` parameter/secret (`firebase functions:secrets:set ADMIN_EMAIL`).
2. **Firestore Security Rules (`firestore.rules`):**
   - `isAdmin()` checks `request.auth.token.email_verified == true` against the configured admin email or the `admins/{uid}` registry collection. Update the allowlisted email in `firestore.rules` and redeploy (`firebase deploy --only firestore:rules`) if you change your administrator email later.

---

## 3. GitHub Pages Deployment

1. Build or push the repository (`index.html`, `memories/`, `journal/`, `admin/`, `assets/`, `data/`, `firebase-applet-config.json`, `favicon.svg`, `robots.txt`, `sitemap.xml`) to your repository (`YOUR_USERNAME.github.io` on `main`).
2. Under **Repository Settings -> Pages**, deploy from branch `main` (`/ (root)`).
3. **Important security rule:** Public repositories expose all committed static JSON/image files directly. Draft memories (`status: "draft"`), draft journal entries (`status: "draft"`), and unpublished projects (`published: false`) are stored privately in Firestore under admin-only rules and are automatically stripped from exported/synced `data/*.json` files. Never commit `.env` files, private API keys, or private photographs.
4. For server-side session verification and `/sync-github` automation when running outside Node/Express on static GitHub Pages, deploy `functions/index.js` to Firebase Cloud Functions and update `/admin/adminApiClient.js` base URL if hosting on a separate origin.

---

## 4. Formspree Contact Form

- Configured public endpoint: `https://formspree.io/f/mvkodere` (stored in `assets/js/config.js` and `data/settings.json`).
- Editable inside `/admin/` -> **Contact Settings** (no private Formspree API keys required in frontend code).
