# Deployment Guide — GitHub Pages + Firebase Auth + Firestore

This portfolio works directly on **GitHub Pages** without running `npm start` or deploying Firebase Cloud Functions:

1. **GitHub Pages (Static Frontend)** — Hosts `/`, `/memories/`, `/journal/`, and `/admin/`.
2. **Firebase Authentication (Email + Password)** — Signs in the administrator securely and verifies email ownership.
3. **Firebase Firestore + Deployed Security Rules (`firestore.rules`)** — Enforces server-side administrator authorization on every read/write and stores live portfolio edits immediately visible on GitHub Pages.
4. **Optional Firebase Cloud Functions (`functions/`)** — Only needed if you later want `/admin/` saves to also commit updated `data/*.json` files back to your GitHub repository.

---

## Step 1: Firebase Console Setup (Works from Android Chrome)

1. Open [Firebase Console](https://console.firebase.google.com/) and select your project (`gen-lang-client-0115010363`).
2. **Enable Email/Password Sign-In**:
   - Go to **Build → Authentication → Sign-in method**.
   - Click **Email/Password**, enable **Email/Password**, and click **Save**.
   - (Keep Email link / Google / Phone disabled.)
3. **Create Your Administrator Account**:
   - Go to **Authentication → Users → Add user**.
   - Enter your configured administrator email (`mmanager268@gmail.com`) and a strong password, then click **Add user**.
4. **Authorize Your GitHub Pages Domain**:
   - Go to **Authentication → Settings → Authorized domains → Add domain**.
   - Add your GitHub Pages hostname (for example `yourusername.github.io`, without `https://` or paths).

---

## Step 2: Push to GitHub & Sign In

1. Push the updated repository files (or build output) to GitHub Pages.
2. Open `https://<yourusername>.github.io/<repo>/admin/` on Chrome (Android or desktop).
3. Sign in with your administrator email and password.
4. If your Firebase account has not verified its email yet, tap **Send Verification Email**, open the verification link in Gmail, then tap **I Verified My Email — Continue**.
5. Once unlocked, edits saved in `/admin/` write directly to Firestore (enforced by server-side `firestore.rules`) and immediately appear on your live public GitHub Pages site.

---

## Optional: Deploy Cloud Functions for GitHub Repository Mirroring (`functions/`)

> Only required if you want admin changes to also commit JSON files into GitHub (`data/*.json`). Cloud Functions v2 requires the Firebase **Blaze** plan.

From Google Cloud Shell ([shell.cloud.google.com](https://shell.cloud.google.com/)) or a terminal:

1. Create a **Fine-Grained GitHub Personal Access Token** (`github.com → Settings → Developer settings → Personal access tokens → Fine-grained tokens`) with **Contents: Read and write** on your portfolio repository only.
2. Set Firebase Function secrets and deploy:
   ```bash
   npm install -g firebase-tools
   firebase login
   cd functions && npm install && cd ..
   firebase use gen-lang-client-0115010363
   firebase functions:secrets:set ADMIN_UID
   firebase functions:secrets:set ADMIN_EMAIL
   firebase functions:secrets:set ALLOWED_ORIGINS
   firebase functions:secrets:set GITHUB_TOKEN
   firebase functions:secrets:set GITHUB_OWNER
   firebase functions:secrets:set GITHUB_REPO
   firebase functions:secrets:set GITHUB_BRANCH
   firebase deploy --only functions
   ```
3. Paste the deployed HTTPS URL into `CLOUD_FUNCTIONS_CONFIG.adminApiUrl` in `assets/js/config.js` and push to GitHub.

