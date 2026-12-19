# Security and Backup
Updated 18 Dec 2026

## In place
- Secrets live in Cloudflare (ADMIN_USERNAME, ADMIN_PASSWORD, JWT_SECRET, ONESIGNAL_API_KEY), never in GitHub or the website code.
- Owner sign-in compared in constant time. Signed session tokens (HS256) valid 7 days. Tokens are sent in a header, not a cookie, so cross-site request forgery does not apply.
- Failed sign-ins: 5 failures lock that address for 15 minutes. Failed and successful sign-ins are logged.
- Roles: Owner, Editor, Journalist. Every admin action is checked on the server, never only in the page. Suspending an account blocks it on its next request.
- Team passwords hashed with PBKDF2-SHA256 (100,000 rounds, random salt). Minimum 10 characters.
- Input checks on the server: sections, statuses, image types and size, https-only video links, text length. All text shown on pages is escaped (no HTML injection). Database queries use bound values (no SQL injection).
- Uploads: only JPG, PNG, WEBP or GIF, detected from the file itself, max 500 KB.
- Security headers on all responses. Admin page is noindex. robots.txt blocks /admin and /api/.
- Activity log of sign-ins and changes (owner only).
- HTTPS is automatic on workers.dev.

## Not in place yet (be honest)
Two-factor sign-in, email password reset, Cloudflare rate-limit rules, automatic scheduled backups, cookie consent, a content-security-policy header, audit of third-party scripts (OneSignal loads only after someone presses Follow). No system is unhackable; these are the known gaps.

## Backup (do now, then monthly)
Cloudflare > Storage & Databases > D1 > signal-news-db > Export. Keep the file private (it holds follower tokens, password hashes and photos). Never put it in a public GitHub repo.

## If the owner login is lost
Set new ADMIN_USERNAME / ADMIN_PASSWORD secrets in Cloudflare (Workers > signal-news > Settings > Variables and Secrets). Changing JWT_SECRET signs everyone out.

## If a team account is compromised
Owner: Admin > Team > Suspend (immediate), then Reset password or Delete. Check Admin > Activity for what that account did.

## Incident steps
1. Suspend or delete the account. 2. Change JWT_SECRET (signs everyone out). 3. Review Admin > Activity and All posts. 4. Export the database. 5. Tell Claude what happened.
