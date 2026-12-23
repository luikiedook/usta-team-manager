# CourtSide USTA — League Tennis Team Manager

A zero-build-step web app for managing your USTA League tennis team across seasons, importing schedules & rosters from **TennisLink Excel exports**, tracking player availability, setting lineups, recording match scores, and communicating via SMS or copy-paste.

## Key Features
- **Season-Aware USTA Formats**:
  - **Winter preset**: `1 Singles / 4 Doubles` (9 players)
  - **Spring / Summer / Fall presets**: `2 Singles / 3 Doubles` (8 players)
  - Per-match format overrides supported
- **TennisLink Excel Import & Manual Editing**:
  - Upload TennisLink **"Send to Excel"** exports (`.xls` HTML table, `.csv`, `.tsv`) or paste table rows directly
  - Replacing the roster or schedule clears sample/old rows cleanly
  - Automatically handles whole-number NTRP ratings (`3` → `3.0`), extracts Captain/Co-Captain info, auto-detects Home vs. Away, and pulls Opposing Captain names & phone numbers
  - Displays **30-minute earlier warm-up times** on the Schedule & Availability page (e.g., a `4:00 PM` TennisLink match shows as `3:30 PM` warm-up)
- **Team Availability Matrix**:
  - Low-friction player picker (no accounts or passwords for teammates)
  - Tap **In / Maybe / Out** with optional notes + live spot counts per match
- **Captain Lineup Builder**:
  - Multi-device synced **Captain PIN** (stored securely as a non-listable hash in Firestore)
  - Groups players by availability with NTRP ratings and season matches played
  - Prevents double-booking across courts + **Auto-Fill Available** balanced by playing time
  - Supports marking any court(s) as **`DEFAULT`** in both the builder and outgoing lineup texts
  - One-click **Copy Lineup** formatted for team group texts or opposing captain exchange
- **Scores & Results** (editable by all team members):
  - Court-by-court scorecards supporting Set 1, Set 2, Set 3 / 10-point Match Tiebreaks, Defaults, and Retirements
  - Auto-calculates Team Record, Individual Courts, Sets W–L, Games W–L (USTA tiebreakers), and individual Player Season W–L leaderboards
  - One-click **Copy Scorecard** for group chats or TennisLink entry
- **Captain Messaging Hub** (Free — no paid SMS gateway):
  - Editable templates for **Whole Team**, **Match Lineup & Subs**, and **Opposing Captain**
  - One-click **Copy Message**, **Copy Phone Numbers**, and native mobile **`sms:` deep-links**
- **$0 Hosting Ready**:
  - Runs locally in **Local Demo Mode** (`localStorage`) with zero dependencies
  - Ready for free **Firebase Spark Plan** (Cloud Firestore + Anonymous Auth + Firebase Hosting + optional Firebase Analytics)

---

## Run Locally (No Node.js Required)

On Windows PowerShell:
```powershell
.\start-local.ps1
```
Then open `http://localhost:5173` on your PC (or the printed `Phone:` LAN URL on your phone over Wi-Fi). You can also double-click `public/index.html` directly for offline Local Demo Mode.

---

## Deploy Free on Firebase Spark ($0/month, No Credit Card)

### Prerequisites
- **Node.js 20, 22, or 24 LTS** *(recommended: **Node 24 LTS** — `firebase-tools` currently requires Node 20/22/24 and may fail on Node 26)*.
  - Download from [nodejs.org](https://nodejs.org/en/download) or install via `fnm` / `nvm`:
    ```bash
    fnm install 24
    fnm use 24
    ```
- A free Google / Firebase account.

### Step 1: Create a Firebase Project
1. Go to [console.firebase.google.com](https://console.firebase.google.com) and click **Create a project** (stays on the free **Spark** plan — no credit card required).
2. Note your **Project ID** (e.g., `my-usta-team`).

### Step 2: Enable Anonymous Authentication
1. In the Firebase Console, open **Build → Authentication → Sign-in method** (click **Get Started** if prompted).
2. Select **Anonymous**, toggle **Enable**, and click **Save**.
   *(Teammates sign in silently in the background with zero passwords, while Firestore Security Rules protect captain-only data.)*

### Step 3: Sign In with Firebase CLI & Link Your Project
From the project root directory:
```bash
npx -y firebase-tools@latest login
```
Create `.firebaserc` from the example file (`.firebaserc` is gitignored):
```bash
cp .firebaserc.example .firebaserc
```
Edit `.firebaserc` and replace `your-firebase-project-id` with your actual **Project ID**:
```json
{
  "projects": {
    "default": "your-firebase-project-id"
  }
}
```

### Step 4: Create Your Free Cloud Firestore Database & Web App
Create the `(default)` Standard-edition Firestore database (included free on the Spark plan):
```bash
npx -y firebase-tools@latest firestore:databases:create "(default)" --location=nam5 --edition=standard --project your-firebase-project-id
```
*(Choose a nearby region such as `nam5` for US multi-region, `us-central1`, `us-east1`, etc.)*

Register a Web App in your Firebase project:
```bash
npx -y firebase-tools@latest apps:create WEB "CourtSide USTA" --project your-firebase-project-id
```
Copy the returned `appId` and fetch your SDK config:
```bash
npx -y firebase-tools@latest apps:sdkconfig WEB <YOUR_APP_ID> --project your-firebase-project-id
```

### Step 5: Configure `public/js/firebase-config.js`
Copy the example config file (`public/js/firebase-config.js` is gitignored so your config won't be committed to Git, but it **will** be deployed to Firebase Hosting):
```bash
cp public/js/firebase-config.example.js public/js/firebase-config.js
```
Paste your Firebase Web App values into `public/js/firebase-config.js`:
```js
window.COURTSIDE_FIREBASE_CONFIG = {
  apiKey: "YOUR_API_KEY",
  authDomain: "your-firebase-project-id.firebaseapp.com",
  projectId: "your-firebase-project-id",
  storageBucket: "your-firebase-project-id.firebasestorage.app",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID",
  measurementId: "YOUR_MEASUREMENT_ID",   // Optional (enables Firebase Analytics)
  defaultTeamId: "your-firebase-project-id" // Loads your team at root URL without ?team=
};
```

### Step 6: Deploy Firestore Rules, Indexes, and Hosting
```bash
npx -y firebase-tools@latest deploy --only firestore:rules,firestore:indexes,hosting --project your-firebase-project-id
```
When the deploy finishes, Firebase prints your live URL:
```text
https://your-firebase-project-id.web.app
```

### Step 7: First-Time Captain Setup
1. Open your live `.web.app` URL on your PC first (the first browser to connect bootstraps the team document in Firestore).
2. Verify the top header badge shows **Firebase Live** (green).
3. Unlock **Captain Mode** (initial demo PIN: `1234`), go to **Admin → Change Captain PIN**, and set your own Captain PIN.
   - Your custom PIN syncs securely to Firestore so all other devices (including your phone and co-captains) immediately require the new PIN.
4. Import your TennisLink **Player Roster** and **Match Schedule** `.xls` spreadsheets (or add players/matches manually), then share `https://your-firebase-project-id.web.app` with your team!

### Redeploying Future Updates
After editing files in `public/` or `firestore.rules`:
```bash
npx -y firebase-tools@latest deploy --only hosting,firestore:rules
```

---

## Security Rules Note
The included `firestore.rules` file provides prototype Security Rules that:
- Require Firebase Authentication (Anonymous Auth) for all reads and writes
- Isolate player phone numbers, emails, notes (`player_contacts`), and opposing captain phone numbers (`match_contacts`) to captains only
- Allow all team members to update their own availability and save match court scores (`courtScores`, `teamScore`, `status`) while blocking edits to lineups, schedules, or team settings
- Store Captain PIN verification hashes in a non-listable `captain_pins` subcollection with automatic device revocation when the PIN is rotated

Review and verify `firestore.rules` before sharing your deployment broadly.

---

## Support This Project
If you find CourtSide USTA helpful for managing your tennis team, consider supporting its development:

[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/luikiedook)
