# Security and Backup
## In place
Secrets stored in Cloudflare (not in code). Passwords compared in constant time. Signed admin tokens. 5 failed logins lock an address for 15 minutes. Server checks all inputs (section list, image types and size, video links https only). Photos validated by type. Admin API needs a valid token.
## Not yet (be honest)
Two-factor sign-in, multiple roles, activity log, security headers review, backups on a schedule, cookie consent.
## Backup (do now, then monthly)
Cloudflare > Storage & Databases > D1 > signal-news-db > Export. Keep the file somewhere private (never a public GitHub repo: it holds follower tokens).
## If admin access is lost
Set new ADMIN_USERNAME / ADMIN_PASSWORD secrets in Cloudflare (Workers > signal-news > Settings > Variables and Secrets). Old sessions stop working if JWT_SECRET is also changed.
## Incident steps
1. Change JWT_SECRET and ADMIN_PASSWORD. 2. Review recent posts in /admin. 3. Export the database. 4. Tell Claude what happened.
