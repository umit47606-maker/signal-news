# Deploy this version (Cloudflare Workers + D1)

1. **Database first.** Cloudflare dashboard > Storage & Databases > D1 > signal-news-db > Console.
   Paste the contents of `backend/migrate-001.sql` and run it ONCE.
   It only adds columns and a table. No post, follower or image is changed or deleted.
   (New empty database instead? Run `backend/schema.sql`.)
2. **Then deploy the code** (push to GitHub, or `npx wrangler deploy`).
   Make sure `database_id` in `wrangler.jsonc` is your real D1 id.
3. **Secrets** (Worker > Settings > Variables and Secrets): `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `JWT_SECRET`.
   Use a long random password. Never put them in GitHub.
4. **Admin page:** `https://YOUR-WORKER-ADDRESS/admin`

Optional: the old posts still carry their random like numbers (the website now shows likes as real counts for new posts).
To reset them to zero, run: `UPDATE posts SET likes = 0;`

## Move your old Railway posts and photos
Admin > **Import from Railway** > Start import (the Railway address is pre-filled).
Do it from a computer, while the old site is still answering. Keep the page open until it says "Finished".
Re-running is safe: posts already copied are skipped, and failed ones are retried.
Followers are not copied (Railway only stored anonymous browser tokens). New visitors follow again.
