#!/bin/sh
# Naija Signal build script. Cloudflare runs this on every deploy ("sh build.sh").
# 1. Files uploaded at the top level of the repo are copied into frontend/ (the public website folder).
# 2. The Worker settings file is written, then the site is deployed.
set -e
cp -f *.html *.css app.js admin.js OneSignalSDKWorker.js _headers frontend/ 2>/dev/null || true
cat > wrangler.jsonc <<'JSON'
{
  "name": "signal-news",
  "main": "worker.js",
  "compatibility_date": "2025-01-01",
  "observability": { "enabled": true },
  "vars": { "ONESIGNAL_APP_ID": "e1040dfb-4438-45cb-b435-168d00f3a915" },
  "assets": {
    "directory": "./frontend",
    "binding": "ASSETS",
    "html_handling": "none",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*", "/uploads/*", "/admin", "/s/*", "/sitemap.xml", "/robots.txt"]
  },
  "d1_databases": [{ "binding": "DB", "database_name": "signal-news-db", "database_id": "e44f56f7-df2a-459b-bd9b-059ae2f78431" }]
}
JSON
npx wrangler deploy
