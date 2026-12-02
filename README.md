# TSS Store Dashboard

Store management dashboard for The Souled Store — bulk upload stores and find all pincodes within a radius of any store.

## Quick Start (Local)

### 1. Backend

```bash
cd backend
cp .env.example .env   # already done
npm install
npm run dev            # runs on http://localhost:5001
```

### 2. Frontend

```bash
cd frontend
cp .env.example .env
# Add your Google Maps API key in frontend/.env:
# VITE_GOOGLE_MAPS_KEY=AIza...your_key_here
npm install
npm run dev            # opens http://localhost:5173
```

### 3. Login (Slack OTP + access control)

1. Enter your `@thesouledstore.com` email on the login page
2. **Onboarded users** receive a 6-digit OTP in their Slack DM (from MrSoul)
3. **New users** see an unauthorised message — MrSoul notifies `devansh.saxena@thesouledstore.com` with the OTP to share for first-time onboarding
4. After first successful login, the user is auto-approved and gets OTPs directly on Slack next time

Configure `SLACK_BOT_TOKEN` in `backend/.env` (see `.env.example`). The Slack app needs `users:read.email`, `chat:write`, and `im:write` scopes.

**Store admin:** only `devansh.saxena@thesouledstore.com` can add, edit, delete, or bulk-upload stores.

---

## Features

### Pincode Finder (Dashboard)
1. Select any store from the dropdown
2. Choose a range: 5 / 10 / 12 / 15 / 20 km
3. Click **Find Pincodes** → fetches all 6-digit pincodes within that radius via OpenStreetMap
4. View results as chips + table with distance, area, city, state
5. **Copy All** (comma-separated) or **Export CSV**

### Store Manager
- **Bulk upload** any JSON file in the same format as `tss.json` (drag & drop or file picker)
- **Add single store** via form (store name, lat/lon, address, hours, etc.)
- Search/filter stores
- Delete stores with confirmation

---

## Google Maps API Key

Get one from [Google Cloud Console](https://console.cloud.google.com/) — enable the **Maps JavaScript API**.
Add to `frontend/.env`:
```
VITE_GOOGLE_MAPS_KEY=AIza...
```

The map shows the store location with a radius circle. The pincode search itself is free (OpenStreetMap) — no extra API quota needed.

---

## Deploy

Both services run on Railway, in the **Retail Projects** project.

| Service | Root dir | URL |
|---|---|---|
| `store-manager-api` | `backend/` | https://store-manager-api-production-3189441d.up.railway.app |
| `store-manager-web` | `frontend/` | https://store-manager-web-production.up.railway.app |

### Backend (`store-manager-api`)

Railway runs `npm start` (`node index.js`). Required variables:

| Variable | Value |
|---|---|
| `JWT_SECRET` | random secret — rotating it logs everyone out |
| `FRONTEND_URL` | the web service URL (CORS allow-list, comma-separated) |
| `DB_PATH` | `/data/store_dashboard.db` |
| `STORE_ADMIN_EMAIL` | `devansh.saxena@thesouledstore.com` |
| `SLACK_BOT_TOKEN` | `xoxb-...` — **login does not work without this** |

`PORT` is injected by Railway; don't set it.

**The volume matters.** SQLite holds the stores, the authorized-user list and the
pincode cache. A volume is mounted at `/data` and `DB_PATH` points inside it — without
that, every redeploy starts from an empty database and re-seeds from
`data/tss-stores.seed.json`, losing all edits and onboarded users.

### Frontend (`store-manager-web`)

Railway runs `npm run build` then `npm start`, which serves `dist/` via `server.cjs`
(SPA fallback, the same thing `vercel.json` does on Vercel).

| Variable | Value |
|---|---|
| `VITE_API_URL` | the API URL **plus `/api`**, over `https://` |
| `VITE_GOOGLE_MAPS_KEY` | optional — without it the map area shows a hint instead |

Vite inlines `VITE_*` at **build** time, so changing either one needs a redeploy,
not just a restart.

### Background jobs

The API process also runs three cron jobs (IST) — see `lib/scheduler.js`.
Set `DISABLE_SCHEDULER=1` to turn them off (recommended for local dev).

Note that the monthly centroid rebuild writes `data/pincode_centroids.json` inside
the container, so a redeploy resets it to the committed copy and the job simply
refetches on its next run.

### Pincode search reliability

Public Overpass mirrors are individually unreliable, so `lib/overpassClient.js`
hedges across five of them and is tunable without a code change:
`OVERPASS_MIRRORS`, `OVERPASS_TIMEOUT_MS`, `OVERPASS_HEDGE_MS`,
`OVERPASS_BUDGET_MS`, `OVERPASS_COOLDOWN_MS`, `OVERPASS_USER_AGENT`.

Only add **full-planet** mirrors. Regional extracts (e.g. `overpass.osm.ch`) answer
HTTP 200 with zero elements for Indian bounding boxes rather than failing.

---

## Data Format

The bulk upload accepts the exact same JSON format as the API response:

```json
[
  {
    "id": 3,
    "store_name": "Bandra, Mumbai",
    "latitude": "19.063825998028424",
    "longitude": "72.83585941845854",
    "address": "...",
    "city_name": "MUMBAI",
    "state_name": "Maharashtra",
    "pincode": "400050",
    ...
  }
]
```

Existing store IDs are updated, new IDs are inserted.
