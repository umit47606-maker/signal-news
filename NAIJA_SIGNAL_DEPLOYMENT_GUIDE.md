# Deployment Guide
## How a change goes live
Upload files to the TOP LEVEL of the GitHub repo (umit47606-maker/signal-news) and commit. Cloudflare rebuilds automatically (about 1 minute). Check Workers & Pages > signal-news > Deployments.
## Quirks to remember
- The repo has no wrangler.jsonc. The build command writes one (see build.sh). Do not add a second one.
- Cloudflare limits the build-command text to about 512 characters, so the real logic is in build.sh and the command should be exactly: sh build.sh
- Website files uploaded at the top level are copied into frontend/ by build.sh. Old copies in frontend/ are overwritten.
- New database tables must be created in D1 (Console) before deploying code that uses them. Run schema.sql statements one at a time.
## Environment
Secrets: ADMIN_USERNAME, ADMIN_PASSWORD, JWT_SECRET, ONESIGNAL_API_KEY. Variable: ONESIGNAL_APP_ID (in build.sh).
## Free plan limits to watch
Workers requests per day, D1 storage and daily reads/writes. Check Cloudflare's current free-plan pages. Do not add a card or upgrade without a decision.
