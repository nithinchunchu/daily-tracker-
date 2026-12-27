# 30-Day SOC & Daily Tracker (PWA)

A mobile-friendly, offline-capable Progressive Web App (PWA) built from the 30-day cybersecurity study plan workbook to track everything on both **laptop and phone**:

- **Today dashboard:** Active day selector (or auto-pick from a start date), 4 progress cards, study focus with clickable Docs / YouTube / Task links, daily notes, repeating 7-day meals, Job Applications counter, and next routine countdown.
- **30-Day Plan:** Search, `All / Remaining / Done` filters, completion checkboxes, and per-day notes.
- **Daily Timetable:** 14 daily blocks with live **NOW** highlight, per-day checkmarks, custom habits, and per-slot **🔔 / 🔕** reminder toggles.
- **Tools & Resources:** All 15 tools with official docs, YouTube links, color-coded **Free / Paid** badges, pricing caveats, search, and filters.
- **Kitchen Planner:** Vegetable shopping list (Day 1 & Day 4 trips, custom items, storage notes) plus repeating 7-day cooking plan and food-safety notes.
- **Reminders, Tips & Sync:** Browser popup reminders + optional chime, repeating `.ics` calendar alarms export for phone lock-screen alerts, real-time Supabase cloud sync, manual JSON/CSV backup & restore, dark/light mode, and your 5 daily suggestions.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Main app shell and navigation |
| `styles.css` | Responsive light/dark theme (sidebar on laptop, bottom tab bar on phone) |
| `app.js` | UI views, state management, filters, and backup/CSV exports |
| `data.js` | Preloaded workbook data (30-day plan, timetable, tools, shopping, cooking, suggestions) |
| `cloud-sync.js` | Zero-dependency Supabase Auth, REST, and Realtime WebSocket sync (pre-configured with your project URL and publishable key) |
| `reminders.js` | Browser notification scheduler, Web Audio chime, and `.ics` calendar exporter |
| `manifest.json`, `sw.js`, `icon.*` | PWA install metadata, offline caching service worker, and app icons |
| `supabase-setup.sql` | Database schema, strict per-user RLS policies, and Realtime setup (already applied to your project) |

> **Security note:** `cloud-sync.js` contains only your Supabase **project URL** and **publishable key** (`sb_publishable_...`), which are designed for frontend apps and protected by Row-Level Security (`auth.uid() = user_id` with `anon` revoked). Never add a `service_role` or secret key to this repository.

## Run Locally

- **Instant (offline):** Double-click `index.html` in Chrome or Edge.
- **Local server (enables PWA install + Service Worker):**
  ```bash
  python -m http.server 8080
  ```
  Then open `http://localhost:8080`.

## Deploy to GitHub + Render (Free Static Site)

### 1. Upload to GitHub

1. Create a new repository on [GitHub](https://github.com/new) (e.g., `daily-tracker`). Keep **Public** or **Private** (either works with Render). Do not initialize with a README since one is already in this folder.
2. Either upload all files directly via **Add file → Upload files**, **or** push with Git:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: 30-day daily tracker PWA"
   git branch -M main
   git remote add origin https://github.com/<your-username>/daily-tracker.git
   git push -u origin main
   ```

### 2. Host on Render

1. Sign in to [Render](https://dashboard.render.com/) and click **New + → Static Site**.
2. Connect your GitHub account and select the `daily-tracker` repository.
3. Use these settings:
   - **Branch:** `main`
   - **Build Command:** *(leave empty)*
   - **Publish Directory:** `.`
4. Click **Deploy Static Site**. Render will give you a live HTTPS URL like `https://daily-tracker-xxxx.onrender.com`.

### 3. Finish Supabase Auth URL (Important for email confirmation)

1. In your **Supabase Dashboard → Authentication → URL Configuration**, set **Site URL** to your Render URL (`https://<your-app>.onrender.com`) and add it under **Redirect URLs**.
2. This ensures email confirmation links redirect straight back to your live app.

### 4. Install on Phone & Enable Live Sync

1. Open your Render URL on your **laptop** → **Sync** tab → enter your email & password (6+ chars) → tap **Create Account** *(confirm the email if sent, then Sign In)*.
2. Open the same Render URL on your **phone**:
   - **Android (Chrome):** Menu `⋮` → **Add to Home screen** / **Install app**.
   - **iPhone (Safari):** Share → **Add to Home Screen**.
3. Open **Sync** on your phone → **Sign In** with the same email and password. Every tap syncs live across both devices.

## Reminders Setup

- Open **Sync → Daily Routine Reminders → Enable Reminders** (and **Test Alert** to verify).
- Mute/unmute individual slots in **Timetable** using the **🔔 / 🔕** button.
- Because browsers pause background web alerts when closed, tap **Download Calendar Alarms (`.ics`)** in **Sync** and import it into Google Calendar or Apple Calendar for guaranteed phone lock-screen alerts.

## Updating the App Later

After editing files and pushing to `main` on GitHub, Render redeploys automatically. If an installed phone/laptop app shows a cached older version, bump `CACHE_NAME` in `sw.js` (e.g., `v4` → `v5`).
