# Free Cloud Deployment: TiDB Cloud Starter + Render + Vercel

Deploy Relay for **$0/month with no credit card** using three free tiers:

1. **Database:** [TiDB Cloud Starter](https://tidbcloud.com/) (MySQL-compatible, 5 GiB free, no card)
2. **Backend API & worker:** [Render](https://render.com/) (free Docker Web Service, 512 MB RAM)
3. **Frontend dashboard:** [Vercel](https://vercel.com/) (free static Vite build + `/api/*` same-origin proxy rewrite)

> **Heads-up on free-tier trade-offs**
> - Render's free web service sleeps after **15 minutes of inactivity**; the first request wakes it up in ~30–60 seconds. Adding a free **UptimeRobot** `HEAD` monitor on `/actuator/health/liveness` every 5–10 minutes keeps it awake 24/7 within Render's 750 free monthly hours without spending TiDB Request Units.
> - Vercel proxy rewrites close long-lived SSE streams after short timeouts; Relay **automatically falls back to 5-second HTTP polling** (`● Connected · polling`), so updates continue seamlessly.
> - **Region tip:** Co-locate Render and TiDB in the same region (for example both in **Singapore / `ap-southeast-1`**) to avoid cross-ocean TLS latency (~1–1.5s fresh loads vs ~5–6s across Oregon→Singapore).
> - TiDB Cloud Starter uses distributed SQL on the MySQL wire protocol. Relay's `GET_LOCK('relay_schema_migrate', 15)`, `RELEASE_LOCK()`, `ROW_NUMBER()`, and `DELETE ... LIMIT` are compatible with TiDB; verify startup logs on first boot.

---

## Step 1 — Create the Free Database (TiDB Cloud Starter)

1. Sign in to [tidbcloud.com](https://tidbcloud.com/) → **Create Cluster** → choose **Starter** (free, no card).
2. Open **Connect** → copy:
   - **Host** (e.g., `gateway01.<region>.prod.aws.tidbcloud.com`)
   - **Port** (`4000`)
   - **Username** (e.g., `2AbCdEf.root`)
   - **Password** (generate & save securely)
3. Build your JDBC URL:
   ```text
   jdbc:mysql://<HOST>:4000/test?sslMode=VERIFY_IDENTITY&enabledTLSProtocols=TLSv1.2,TLSv1.3
   ```
   *(You can create an `operations` database in TiDB's SQL Editor and replace `test` with `operations` if preferred.)*

---

## Step 2 — Generate 6 Strong Distinct Credentials

Run this locally **6 times** (never commit or paste into GitHub):

```bash
openssl rand -hex 20
```

Assign one unique 40-character value each to:
- `OPS_ADMIN_PASSWORD`
- `OPS_OPERATOR_PASSWORD`
- `OPS_VIEWER_PASSWORD`
- `OPS_KEY_D1`
- `OPS_KEY_D2`
- `OPS_KEY_D3`

*(Protected mode refuses to start if any of these 6 are weak, missing, or reused.)*

---

## Step 3 — Deploy Backend on Render (Docker)

1. Sign in to [render.com](https://render.com/) → **New** → **Blueprint** → select `Ansharrmaa/relay-device-operations`.
   - Render detects [render.yaml](../render.yaml) automatically (`plan: free`, `rootDir: backend`, `healthCheckPath: /actuator/health/readiness`, 512 MB JVM flags, `DB_POOL_MAX=8`, `OPS_COOKIE_SECURE=true`, `OPS_TRUST_PROXY=true`, `OPS_DEMO=false`).
2. Fill in the prompted `sync: false` secrets:
   - `SPRING_DATASOURCE_URL` → JDBC URL from Step 1
   - `SPRING_DATASOURCE_USERNAME` → TiDB username from Step 1
   - `OPS_PASSWORD` → TiDB password from Step 1
   - `OPS_ADMIN_PASSWORD`, `OPS_OPERATOR_PASSWORD`, `OPS_VIEWER_PASSWORD`
   - `OPS_KEY_D1`, `OPS_KEY_D2`, `OPS_KEY_D3`
3. Wait for build & health check. Verify:
   ```text
   https://<your-service>.onrender.com/actuator/health/readiness
   ```
   Expect `{"status":"UP"}`.

---

## Step 4 — Deploy Frontend on Vercel

1. Edit [frontend/vercel.json](../frontend/vercel.json) so its `/api/:path*` destination points to your real Render hostname (currently wired to `https://relay-backend-yqd6.onrender.com`), then commit and push to `main`.
2. Sign in to [vercel.com](https://vercel.com/) → **Add New Project** → import `Ansharrmaa/relay-device-operations`.
3. Configure:
   - **Root Directory:** `frontend`
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Click **Deploy**.
   - `/api/*` proxies same-origin to Render, so `HttpOnly` + `Secure` + `SameSite=Strict` session cookies and CSRF tokens work cleanly.
   - Deep links (`/devices/D5`, `/incidents/12`) work on reload via the SPA fallback rewrite.

---

## Step 5 — Verify & Run Simulator

1. Open your Vercel URL → sign in as `admin`, `operator`, or `viewer` using the passwords from Step 2.
2. Optional: stream live device telemetry from your laptop directly to Render:
   ```powershell
   $env:API_URL='https://<your-service>.onrender.com/api/v1'
   $env:OPS_KEY_D1='<your-D1-key>'
   $env:OPS_KEY_D2='<your-D2-key>'
   $env:OPS_KEY_D3='<your-D3-key>'
   java simulator/Simulator.java
   ```
