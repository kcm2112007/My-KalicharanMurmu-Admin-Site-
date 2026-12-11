# Deployment Guide — GitHub Pages + Firebase Auth + Cloud Functions

This portfolio uses a clean **4-part hybrid architecture** that works completely without running `npm start` on GitHub Pages:

1. **GitHub Pages (Static Frontend)** — Hosts `/`, `/memories/`, `/journal/`, and `/admin/`.
2. **Firebase Authentication (Email + Password)** — Signs in the administrator securely and issues short-lived Firebase ID tokens.
3. **Firebase Cloud Functions (`functions/`)** — Verifies Firebase ID tokens with the Firebase Admin SDK, enforces your server-side administrator allowlist (`ADMIN_UID` / `ADMIN_EMAIL`), and updates portfolio files.
4. **GitHub Repository (`data/*.json` & `assets/images/`)** — Stores published portfolio updates committed securely by your Cloud Function backend (never exposing your GitHub token in frontend JavaScript).

---

## Step 1: Firebase Console Setup (Works from Android Chrome)

1. Open [Firebase Console](https://console.firebase.google.com/) and select your project (`gen-lang-client-0115010363`).
2. **Enable Email/Password Sign-In**:
   - Go to **Build → Authentication → Sign-in method**.
   - Click **Email/Password**, enable **Email/Password**, and click **Save**.
   - (Keep Email link / Google / Phone disabled.)
3. **Create Your Administrator Account**:
   - Go to **Authentication → Users → Add user**.
   - Enter your administrator email and a strong password, then click **Add user**.
   - Copy the **User UID** column for that account (you will store it in `ADMIN_UID`).
4. **Authorize Your GitHub Pages Domain**:
   - Go to **Authentication → Settings → Authorized domains → Add domain**.
   - Add your GitHub Pages hostname (for example `yourusername.github.io`, without `https://` or paths).

> **Important Firebase Billing Note:** Deploying Firebase Cloud Functions v2 (and making outbound HTTPS calls to the GitHub API) requires the Firebase project to be on the **Blaze (Pay-as-you-go)** plan. Light personal admin usage stays well within monthly free quotas, and you can set a low budget alert in Google Cloud Billing.

---

## Step 2: Set Cloud Functions Secrets & Deploy (`functions/`)

From Google Cloud Shell (accessible inside Chrome on Android via [shell.cloud.google.com](https://shell.cloud.google.com/)), GitHub Codespaces, or a terminal:

1. Create a **Fine-Grained GitHub Personal Access Token** (`github.com → Settings → Developer settings → Personal access tokens → Fine-grained tokens`):
   - Select **Only select repositories** → choose your portfolio repository.
   - Permissions → **Repository permissions → Contents → Read and write**.
   - Store this token ONLY in Firebase Secrets (never put it in `assets/` or commit it to Git).

2. Install Function dependencies & log in:
   ```bash
   npm install -g firebase-tools
   firebase login
   cd functions && npm install && cd ..
   firebase use gen-lang-client-0115010363
   ```

3. Set required secrets cleanly:
   ```bash
   firebase functions:secrets:set ADMIN_UID
   firebase functions:secrets:set ADMIN_EMAIL
   firebase functions:secrets:set ALLOWED_ORIGINS
   firebase functions:secrets:set GITHUB_TOKEN
   firebase functions:secrets:set GITHUB_OWNER
   firebase functions:secrets:set GITHUB_REPO
   firebase functions:secrets:set GITHUB_BRANCH
   ```
   - `ALLOWED_ORIGINS`: exact GitHub Pages origin, e.g. `https://yourusername.github.io` (no trailing slash).
   - `GITHUB_BRANCH`: usually `main`.

4. Deploy the backend function:
   ```bash
   firebase deploy --only functions
   ```
   Firebase CLI prints the deployed HTTPS URL for `adminApi` (for example `https://us-central1-gen-lang-client-0115010363.cloudfunctions.net/adminApi` or `https://adminapi-...a.run.app`).

---

## Step 3: Wire the Deployed Cloud Function URL into Frontend Config

1. Open `assets/js/config.js`.
2. Paste your deployed HTTPS URL into `CLOUD_FUNCTIONS_CONFIG.adminApiUrl`:
   ```js
   export const CLOUD_FUNCTIONS_CONFIG = {
     adminApiUrl: 'https://us-central1-gen-lang-client-0115010363.cloudfunctions.net/adminApi',
   };
   ```
3. Commit and push to GitHub so GitHub Pages publishes the updated `dist/` build.

---

## Step 4: Verify Security & Admin Login

1. Open `https://<yourusername>.github.io/<repo>/admin/` on Chrome (Android or desktop).
2. Sign in with your Firebase Email + Password account.
3. Confirm the backend verifies your token (`200 /session`) and unlocks the dashboard.
4. Draft entries (`published: false` or `status: "draft"`) remain isolated from public `data/*.json` files when syncing to GitHub.
