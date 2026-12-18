# Naija Signal: Master Progress
Last updated: 18 Dec 2026

## Current status
Live at https://signal-news.naiijasignal.workers.dev (Cloudflare Worker + D1 database, free plan). Old Railway site is no longer used (its old posts were not moved, by decision).

## Completed and tested
- Public site: profile card (Stories / Posts / Followers, real numbers), sections (News, Politics, Entertainment, Sports, Business, Podcast, Videos), story viewer (24h), full-story reader, video links (YouTube / .mp4), share, search, follow.
- Admin dashboard at /admin: overview, new post (photo, video link, section), stories, all posts, import from Railway.
- Admin login (secrets ADMIN_USERNAME / ADMIN_PASSWORD / JWT_SECRET), 5-attempt lockout.
- Photos stored in D1 (shrunk to under 500 KB in the browser).
- Push notifications (built, tested with a simulated OneSignal): follow asks for permission only when Follow is pressed; admin can send an alert when publishing (off by default), send manual alerts, and see history; duplicate alerts blocked.

## Being finished now
- Push notifications need ONE secret to go live: ONESIGNAL_API_KEY (OneSignal > Settings > Keys & IDs > REST API Key), added in Cloudflare > signal-news > Settings > Variables and Secrets. Until then the admin shows a "not connected" warning.
- Phase 2 files must be uploaded to GitHub, then the build command is switched to `sh build.sh`.

## Not started
Article drafts/scheduling, roles (Super Admin, Editor, ...), ad portal, cookie consent and analytics, Signal Explainer / Check / Radar / AI / Accountability / Live, citizen reports, per-visitor personalised home feed, article pages with SEO URLs, sitemap, newsletter.

## Known issues and risks
- Only one admin account (no roles yet). No two-factor sign-in yet. Admin secrets are shared in chat history once: rotate the password after launch.
- Likes are stored per browser only (no server count).
- Images live in D1 (free limits apply): fine for a start, move to R2 only if approved (needs a card).
- Deployment quirks: see NAIJA_SIGNAL_DEPLOYMENT_GUIDE.md.

## Files changed in the latest session
worker.js, app.js, admin.html, admin.js, admin.css, OneSignalSDKWorker.js, schema.sql, build.sh

## Tests performed
Worker: 30 automated checks against a SQLite copy of the schema (login, posts, stories, uploads, import, push, duplicates, failures). Browser: site and admin click-through with a mock API. Not yet tested: real push delivery on a phone, anything on the live Cloudflare site beyond the owner's own checks.

## Exact next task
1. Owner uploads this folder's files to the GitHub repo top level, adds ONESIGNAL_API_KEY secret.
2. Switch Cloudflare build command to `sh build.sh`, rebuild.
3. Test: Follow on a phone, publish a post with "send notification" ticked, confirm the alert arrives.
4. Then Phase 3 (Trust): article pages + drafts, Signal Check, corrections.

## Resuming without starting over
Read this file and NAIJA_SIGNAL_DEPLOYMENT_GUIDE.md, inspect the repo, continue at "Exact next task".
