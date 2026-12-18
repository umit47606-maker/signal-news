# Technical Architecture
- Hosting: Cloudflare Worker "signal-news" (free plan), address signal-news.naiijasignal.workers.dev.
- Code: worker.js (API: posts, stories, uploads, follow, admin login, push, import). Website files served as static assets from frontend/.
- Database: Cloudflare D1 "signal-news-db". Tables: posts, images (photos as BLOB), followers, login_attempts, stories, notifications. Schema in schema.sql.
- Frontend: plain HTML/CSS/JS (index.html, app.js, feed.css; admin.html, admin.js, admin.css). No framework.
- Push: OneSignal web push, app "Naija signal App". Browser SDK is loaded only after a visitor presses Follow. Service worker: OneSignalSDKWorker.js. Sending happens only inside the Worker with the secret ONESIGNAL_API_KEY.
- Secrets (Cloudflare, never in GitHub): ADMIN_USERNAME, ADMIN_PASSWORD, JWT_SECRET, ONESIGNAL_API_KEY. Public variable: ONESIGNAL_APP_ID.
- Build: GitHub (main) -> Cloudflare Workers Builds -> `sh build.sh` (copies top-level files into frontend/, writes wrangler.jsonc, deploys).
