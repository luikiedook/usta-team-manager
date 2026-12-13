# CourtSide USTA — League Tennis Team Manager

A zero-build-step web app for managing your USTA League tennis team across seasons, syncing data from **TennisLink**, tracking player availability, setting lineups, and communicating via SMS or copy-paste.

## Key Features
- **Season-Aware USTA Formats**:
  - **Winter preset**: `1 Singles / 4 Doubles` (9 players)
  - **Spring / Summer / Fall presets**: `2 Singles / 3 Doubles` (8 players)
  - Per-match format overrides supported
- **TennisLink (`tennislink.usta.com`) Sync**:
  - Upload TennisLink **"Send to Excel"** exports (`.xls` HTML table, `.csv`, `.tsv`)
  - Copy-paste directly from TennisLink Match Schedule or Player Roster tables
  - Optional 1-click browser bookmarklet to extract visible TennisLink tables as JSON
- **Team Availability Matrix**:
  - Low-friction player picker (no account creation needed for teammates)
  - Tap **In / Maybe / Out** with optional notes + live spot counts per match
- **Captain Lineup Builder**:
  - Captain PIN mode (default demo PIN: `1234`)
  - Groups players by availability with NTRP ratings and season matches played
  - Prevents double-booking across courts + **Auto-Fill Available** balanced by playing time
  - One-click **Copy Lineup** formatted for group texts or opposing captain exchange
- **Captain Messaging Hub** (Free — no SMS API fees):
  - Editable templates for **Whole Team**, **Match Lineup & Subs**, and **Opposing Captain**
  - One-click **Copy Message**, **Copy Phone Numbers**, and native mobile **`sms:` deep-links**
- **\$0 Hosting Ready**:
  - Runs immediately locally in **Local Demo Mode** (persisted in `localStorage`)
  - Ready for free **Firebase Spark Plan** (Cloud Firestore + Firebase Hosting)

## Run Locally (No Node.js Required)
On Windows PowerShell:
```powershell
.\start-local.ps1
```
Then open `http://localhost:5173` in your browser (or double-click `public/index.html` directly for offline Local Demo Mode).

## Deploy Free on Firebase Spark (\$0/mo)
1. Create a free Firebase project at https://console.firebase.google.com (Spark plan — no credit card required).
2. Enable **Authentication → Anonymous** and **Cloud Firestore** (Production mode).
3. Register a Web App and copy `public/js/firebase-config.example.js` to `public/js/firebase-config.js` with your Firebase config (or enter it directly in the app under **TennisLink Sync & Settings**).
4. Deploy with Firebase CLI (requires Node.js):
   ```bash
   npx -y firebase-tools@latest login
   npx -y firebase-tools@latest use <your-project-id>
   npx -y firebase-tools@latest deploy --only firestore:rules,hosting
   ```
