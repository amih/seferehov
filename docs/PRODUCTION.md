# Production

One home server runs everything: nginx, the API (systemd `seferehov`, port 3870), PostGIS in Docker, Ollama, the spine cutter, the OCR services and the catalogue refresh timers. Local catalogues: the Open Library monthly dump (`deploy/ol-refresh.sh`), the Hebrew title index (`deploy/refs-refresh.sh`) and publishers' sites (`server/scripts/sites.js`, only where robots.txt and the terms allow; the bot explains itself at `/bot`).

- **Deploy**: `deploy/deploy.sh` — refuses a dirty tree, builds, rsyncs to `APP_DIR` on the server (from gitignored `deploy/target.private`: `SSH=user@host APP_DIR=/path`), runs migrations, restarts `seferehov`.
- **First install**: copy `deploy/seferehov.service`, `deploy/seferehov-ocr.service` (Surya OCR for Hebrew cover texts; venv steps in the file; also `apt install hspell tesseract-ocr-heb` for the Hebrew spelling fixes and the fallback) `deploy/seferehov-ol-refresh.{service,timer}` `deploy/seferehov-refs-refresh.{service,timer}`, `deploy/seferehov-sites.{service,timer}` and `deploy/seferehov-geoip.{service,timer}` (the monthly IP → country/city file, `GEOIP_DB` in `.env`; run `deploy/geoip-refresh.sh` once by hand) to `/etc/systemd/system/` (replace `APP_USER`/`APP_DIR`), and `deploy/nginx.conf` to `/etc/nginx/sites-available/` (replace `HOST`, `APP_DIR`).
- **fail2ban** (optional): `deploy/fail2ban/seferehov.conf` → `/etc/fail2ban/filter.d/`, `deploy/fail2ban/seferehov.local` → `/etc/fail2ban/jail.d/`: IPs the app blocks for write abuse are closed at the firewall for an hour.
- **Server `.env`**: `BASE_URL=https://seferehov.com`, SMTP (`noreply@seferehov.com`), Google sign-in, `ADMIN_EMAILS`. Google sign-in needs `BASE_URL/api/auth/google/callback` listed as a redirect URI in the Google Cloud console.

## How updates reach installed apps

No version numbers to bump. Each build:

1. emits content-hashed asset names and a precache list (vite-plugin-pwa, `injectManifest`);
2. writes `version.json` (`<date>.<time>-<git sha>`), which the API echoes as `X-App-Version`.

The app checks for a new service worker on start, when it comes back to the foreground, hourly, and whenever the API reports a different version. The new worker installs in the background and is switched in at a safe moment: on the next screen change, or when the app is in the background, and never while uploads are queued. After the reload a toast shows the new version. For breaking API changes, set `MIN_CLIENT_BUILD` on the server: older clients get HTTP 426 and update immediately.

Server cache rules (see `deploy/nginx.conf`): `/assets/*` immutable for a year; `index.html`, `sw.js`, `version.json`, `manifest.webmanifest` always revalidated.
