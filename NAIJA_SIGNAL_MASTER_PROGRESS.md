# Naija Signal: Master Progress
Last updated: 18 Dec 2026 (late night)

## Current status
Live at https://signal-news.naiijasignal.workers.dev (Cloudflare Worker + D1 database, free plan). Old Railway site is no longer used (its old posts were not moved, by decision).

## Completed and tested
- Public site: profile card (Stories / Posts / Followers, real numbers), sections (News, Politics, Entertainment, Sports, Business, Podcast, Videos), story viewer (24h), full-story reader, video links (YouTube / .mp4), share, search, follow.
- Admin dashboard at /admin: overview, new post (photo, video link, section), stories, all posts, import from Railway.
- Admin login (secrets ADMIN_USERNAME / ADMIN_PASSWORD / JWT_SECRET), 5-attempt lockout.
- Photos stored in D1 (shrunk to under 500 KB in the browser).
- Push notifications (built, tested with a simulated OneSignal): follow asks for permission only when Follow is pressed; admin can send an alert when publishing (off by default), send manual alerts, and see history; duplicate alerts blocked.

## Completed in the latest session (built and tested in a sandbox; live check pending)
- Article pages: every story has its own link /s/<headline-words>-<id> with title, description, share-preview image (Open Graph), NewsArticle data for Google, breadcrumbs, related stories, WhatsApp/Facebook/X/copy-link sharing. Wrong-slug links redirect to the correct one.
- /sitemap.xml and /robots.txt (admin and API blocked from search engines).
- Push alerts now link to the article page. Site share buttons use the article page.
- Push key handling: supports both OneSignal key styles and trims spaces.

## Completed in the latest session (built and tested in a sandbox; live check pending)
- Phone layout: the profile + stories box now shows at the top of the feed on phones and tablets (it was hidden below 940 px wide).
- Publishing tools: save as draft, schedule for later (appears automatically at the chosen time, no cron needed), edit any story, unpublish, archive, pin to top, mark as breaking (red label). Drafts, scheduled and archived stories never appear on the site, article pages, sitemap or related lists.
- Admin: "All posts" shows status tags and Edit / Unpublish / Publish / Delete. The "New post" form has the status, schedule time, breaking and pin controls.
- Database (applied live 18 Dec 2026, additive): posts.status, publish_at, pinned, breaking, updated_at (migrate-002.sql). Existing posts count as published.
- Push alerts only go out when a story is live (not for drafts or scheduled stories; scheduled stories do not send an alert when they go live yet).

## Completed in the latest session (built and tested in a sandbox; live check pending)
- Team accounts and roles: the owner (Cloudflare secrets, unchanged) can create Editor and Journalist accounts, change roles, suspend/reactivate (takes effect immediately), reset passwords and delete accounts. Editors publish, schedule, pin, send alerts and post stories. Journalists can only save drafts and edit their own drafts. Team passwords are stored hashed (PBKDF2-SHA256, 100,000 rounds).
- Activity log (owner only): sign-ins, failed sign-ins, story create/edit/status/delete, 24h stories, alerts, account changes. Passwords are never logged. Latest 3,000 entries kept.
- Security headers (nosniff, referrer policy, frame protection, permissions policy) on every Worker response and on website files (_headers). Admin page marked noindex and no-store.
- Database (applied live 18 Dec 2026, additive): posts.author, users, activity_log (migrate-003.sql).
- Not built yet: Moderator and Advertising Manager roles (they need the moderation queue and ad portal first), two-factor sign-in, password reset by email.

## Being finished now
- Push delivery is NOT yet proven: the two test sends on 18 Dec failed with "Access denied" (OneSignal rejected the key). A retest after the header fix has not been recorded. If it still fails, re-copy the REST API Key into the ONESIGNAL_API_KEY secret.
- The Cloudflare build command currently contains a temporary one-line patch (sed) for the key header, then `sh build.sh`. Once the new worker.js is in GitHub, set the command to exactly: sh build.sh

## Not started
Roles (Super Admin, Editor, ...), ad portal, cookie consent and analytics, Signal Explainer / Check / Radar / AI / Accountability / Live, citizen reports, per-visitor personalised home feed, newsletter, tags and author pages.

## Known issues and risks
- No two-factor sign-in yet. The owner password was shown once in chat history; the owner chose to keep it. Treat this chat as private. Team accounts must be given their passwords privately.
- Likes are stored per browser only (no server count).
- Images live in D1 (free limits apply): fine for a start, move to R2 only if approved (needs a card).
- Deployment quirks: see NAIJA_SIGNAL_DEPLOYMENT_GUIDE.md.

## Files changed in the latest session
worker.js, admin.html, admin.js, _headers, build.sh, schema.sql, migrate-003.sql

## Tests performed
Worker: 110 automated checks against a SQLite copy of the schema (login, posts, stories, uploads, import, push, duplicates, failures, article pages, sitemap, robots, HTML escaping, drafts, scheduling, editing, pinning, archive, roles, suspension, password hashing, activity log, headers); browser: admin draft/edit/unpublish flow and phone layout. Browser: site and admin click-through with a mock API. Not yet tested: real push delivery on a phone, anything on the live Cloudflare site beyond the owner's own checks.

## Exact next task
1. Owner uploads these files to the top level of the GitHub repo. The build rebuilds by itself.
2. Check live: open a story's /s/ link, /sitemap.xml, /robots.txt; paste a story link into WhatsApp and confirm the preview.
3. Retest push (admin > Notifications > send test) and on a phone press Follow.
4. Next build: corrections notices and author names on stories, then cookie consent and privacy-friendly analytics, then Advertise With Us.

## Resuming without starting over
Read this file and NAIJA_SIGNAL_DEPLOYMENT_GUIDE.md, inspect the repo, continue at "Exact next task".
