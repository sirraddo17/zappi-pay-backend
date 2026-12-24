<!-- Owner's runbook: servers, database, hosting, domains, email and partner dashboards. Used by the admin AI assistant (lib/opsGuide.js, tool get_ops_guide) to walk the owner through setup and fixes step by step. Owner only. Keep it in step with how the app is hosted. -->
# ZAPPI PAY Owner's Runbook

## Golden rules

- **Secrets never go in chat.** API keys, passwords, OTPs, PINs, the database URL and webhook signature keys are typed or pasted only into the place they belong (a partner dashboard, Admin → Settings, or the server settings file `.env`). Not into the AI chat, WhatsApp or email. If a screenshot shows one, crop it out — and if one was shared by mistake, rotate it (make a new one and replace the old).
- **Know which window you are in.** "PowerShell" = your Windows computer (C:\Users\user\…). "VPS" = the server, after `ssh root@107.173.6.63` (the prompt shows `root@racknerd-…`). Commands for one don't work in the other.
- **Paste each command once, as one line.** Two commands pasted together run into each other (e.g. `.envcd`). If a command breaks across two lines, paste it again as one.
- **Logging in again starts you in the home folder (`~`).** Go to the app first: `cd /opt/zappi-pay-backend`.
- **Download a backup before big changes** (moving servers, database changes): Admin → Settings → 💾 Backups → Download a backup.
- Nobody (not the AI, not support) needs your keys to help you. Anyone who asks is not genuine.

## Where everything lives

| Part | Where | Notes |
| --- | --- | --- |
| Customer app | Vercel project zappi-pay-frontend → www.zappipay.com.ng | Builds automatically on every push to GitHub |
| Admin app | admin.zappipay.com.ng (same Vercel project) | |
| Backend (API) | RackNerd VPS 107.173.6.63, folder /opt/zappi-pay-backend, run by pm2 as `zappi-pay-api`, port 4000 | nginx + certbot serve https://api.zappipay.com.ng |
| Database | Neon project zappi-pay (AWS US East 2) | Free plan: 100 compute-hours and 0.5 GB per month |
| Code | GitHub sirraddo17/zappi-pay-backend and sirraddo17/zappi-pay-frontend; local copies C:\Users\user\zappi-pay-backend and \zappi-pay-frontend | |
| Domain / DNS | Whogohost (zappipay.com.ng) | `api` A record → 107.173.6.63 |
| Uptime check | cron-job.org "ZappiPay uptime check" → https://api.zappipay.com.ng/api/health | Emails on failure, recovery, TLS expiry |
| Email sending | Resend (domain zappipay.com.ng) | Password resets, alerts, backups |
| support@ forwarding | ImprovMX → sirraddoventures@gmail.com | |
| Old backend | Render (suspended, fallback only) | Delete after about a week of the VPS running well |

## Pushing an update (code from Claude)

1. Download the zip to **Downloads**.
2. In **PowerShell**:
```
cd $HOME\Downloads
Expand-Archive NAME.zip -DestinationPath zp-NAME -Force
Copy-Item zp-NAME\zappi-pay-backend\* $HOME\zappi-pay-backend -Recurse -Force
Copy-Item zp-NAME\zappi-pay-frontend\* $HOME\zappi-pay-frontend -Recurse -Force
```
(Skip a Copy-Item line if the zip has no folder for that repo.)
3. Only if the update changed the database (it will say so):
```
cd $HOME\zappi-pay-backend
for ($i=1; $i -le 3; $i++) { npx prisma db push; if ($LASTEXITCODE -eq 0) { break }; Start-Sleep 5 }
```
If it asks about data loss, answer **no** and ask for help.
4. Push:
```
cd $HOME\zappi-pay-backend; git add .; git commit -m "short note"; git push
cd $HOME\zappi-pay-frontend; git add src; git commit -m "short note"; git push
```
"LF will be replaced by CRLF" warnings are harmless.
5. Update the server — **VPS**:
```
ssh root@107.173.6.63
cd /opt/zappi-pay-backend && git pull && npm ci && npx prisma generate && pm2 restart zappi-pay-api && sleep 5 && curl -s https://api.zappipay.com.ng/api/health
```
Good result ends with `{"ok":true,"service":"zappi-pay-backend"}`. Ignore "npm audit fix --force" (don't run it) and Prisma's "update available" (don't upgrade). Type `exit` to leave the VPS.
6. The frontend updates by itself on Vercel in 1–3 minutes. Reload the app (twice if it still looks old — the app caches itself).

## VPS basics

- Log in: `ssh root@107.173.6.63` (password typing shows nothing — normal).
- Is the API running? `pm2 status` → `zappi-pay-api` should be **online**. The ↺ number counts restarts since setup; if it climbs on its own, check the logs.
- Recent errors: `pm2 logs zappi-pay-api --lines 50` (press Ctrl+C to stop watching). Send a screenshot of the error lines — crop anything that looks like a key or password.
- Restart: `pm2 restart zappi-pay-api` (add `--update-env` after changing `.env`).
- Health: `curl -s https://api.zappipay.com.ng/api/health`
- Disk / memory: `df -h /` and `free -h`.
- Web server: `nginx -t && systemctl reload nginx` (test, then reload). SSL renew test: `certbot renew --dry-run` (certbot renews by itself).
- pm2 starts the API automatically after a reboot (pm2 startup + save are set up). After adding a new app: `pm2 save`.
- Ubuntu "new release available": don't upgrade the operating system without a backup and a plan.

## Server settings (.env)

The file `/opt/zappi-pay-backend/.env` holds the server's secret settings (database URL, partner keys, Neon key…). Never share it or print it.

1. **VPS**: `cd /opt/zappi-pay-backend && nano .env`
2. Move with the arrow keys. Each line is `NAME=value` — `=` with no spaces around it, no quotes.
3. Paste with a right-click. Save: **Ctrl+O**, **Enter**. Exit: **Ctrl+X**.
4. Apply: `pm2 restart zappi-pay-api --update-env`
5. Check a line without showing the value (replace NAME):
```
cd /opt/zappi-pay-backend; awk '/^NAME=/{v=substr($0,index($0,"=")+1); print "length:", length(v), "| has space/quote:", (v ~ /[ "\047]/ ? "YES" : "no")}' .env
```
Nothing printed = the line is missing.
- Keys from partners that live in Admin → Settings (VTpass, Monnify, Squad, Nomba live keys, AI keys) are entered there, not in `.env`.
- After changing the database password in Neon: update `DATABASE_URL` in the VPS `.env` (and your local C:\Users\user\zappi-pay-backend\.env), then restart with `--update-env`.

## Neon database

- **Plan**: Free = 100 compute-hours (CU-hrs) and 0.5 GB storage per project per month. If a project reaches the limit, Neon pauses it until the month resets — the app stops working. The Neon console shows a yellow "nearing free plan limit" bar at 80%.
- **Check usage**: Neon console → Projects (Compute, Storage, History, Network transfer for the month) and Admin → 🗄️ Database (health, size, connections, speed).
- **Upgrade to Launch** (pay for what you use, no monthly minimum; about $0.106 per compute-hour and $0.35 per GB-month — check the Billing page for current prices): Neon console → **Upgrade** (top right) → Launch → the owner enters the card details himself. Then update `.env`: `NEON_STORAGE_LIMIT_GB` / `NEON_COMPUTE_LIMIT_HOURS` to your own warning levels (e.g. 10 and 300) and add `NEON_PRICE_CU_HOUR=0.106` and `NEON_PRICE_GB_MONTH=0.35` for the bill estimate; restart with `--update-env`.
- **On Free**, set `NEON_STORAGE_LIMIT_GB=0.5` and `NEON_COMPUTE_LIMIT_HOURS=100` (no price lines).
- **Saving compute**: the database sleeps after 5 minutes with no queries; background jobs are spaced out when nobody uses the app. Keep-awake pings that touch the database waste hours — the uptime check uses /api/health, which doesn't.
- **API key (for Neon figures in Admin → Database)**: profile → Account settings → Personal API keys → Create new API key → put it in `.env` as `NEON_API_KEY=…` and the project ID (Project → Settings, looks like `fancy-shape-21833872`) as `NEON_PROJECT_ID=…`, then restart with `--update-env`. Known issue: Neon's Cloudflare firewall blocks API calls from the VPS IP (HTTP 403 challenge page) — the key is fine; usage is read on the Neon console until Neon allows the IP. Support tickets come with paid plans (Free plan: community Discord only).
- **Database password**: Neon → project → Roles → reset password → update `DATABASE_URL` everywhere (VPS `.env`, local `.env`). Never paste it in chat.
- **Restore**: Neon keeps history (point-in-time restore on Branches → Restore) within the plan's window; nightly emailed backups (.zpbak) are the second copy — restore with ops/restore-backup.js (docs/BACKUP.md).

## Vercel (frontend)

- Each GitHub push builds a new deployment. Vercel → zappi-pay-frontend → **Deployments**: the top one should be **Ready**.
- "Production deployment failed" email: open the deployment → **Build Logs** → the red error near the bottom; send a screenshot. Old emails are about old commits — check the top deployment first.
- Settings → **Environment Variables**: `VITE_API_URL=https://api.zappipay.com.ng` — type **Config**, not Secret (VITE_ values are public; Vercel won't save them as Secret). After changing a variable: Deployments → top one → ⋯ → **Redeploy**.
- Domains: www.zappipay.com.ng and admin.zappipay.com.ng point at this project.
- App still looks old after a deploy: reload twice (the app caches itself), or close and reopen it.

## Domain and DNS (Whogohost)

- Whogohost → Domains → zappipay.com.ng → **Manage DNS**.
- `api` → A record → `107.173.6.63` (TTL 300). The website and admin records point to Vercel (leave them).
- Email records (Resend sending, ImprovMX forwarding: MX/TXT/CNAME) — don't delete them.
- DNS changes take minutes to a few hours. Check: `nslookup api.zappipay.com.ng` in PowerShell.

## Uptime and alerts

- cron-job.org → "ZappiPay uptime check" calls https://api.zappipay.com.ng/api/health and emails on failure, recovery and TLS (certificate) expiry.
- The app itself emails/pushes the owner for: errors (see `pm2 logs`), database problems (Admin → 🗄️ Database), overdue funding requests, paused partners, low balances, failed backups.
- If the uptime check fails: VPS → `pm2 status` → `pm2 logs zappi-pay-api --lines 50` → `pm2 restart zappi-pay-api`; if pm2 is fine, `systemctl status nginx`; if the server doesn't answer at all, RackNerd → SolusVM control panel → check it's running / reboot.

## Email (Resend and ImprovMX)

- Resend sends from zappipay.com.ng (password resets, alerts, backups). Its key is `RESEND_API_KEY` in `.env`; sender `EMAIL_FROM`.
- Emails not arriving: Resend → Logs (bounced? domain unverified?) → Domains (all records green). Ask the person to check spam.
- support@zappipay.com.ng forwards to sirraddoventures@gmail.com through ImprovMX.

## Partner dashboards (webhooks, IPs, keys)

Server IP for every whitelist: **107.173.6.63**. Webhook base: **https://api.zappipay.com.ng/api/webhooks/**.

| Partner | Webhook URL | Notes |
| --- | --- | --- |
| VTpass | …/webhooks/vtpass | IP whitelisted (approved). Error 027 = IP not whitelisted. Keys in Admin → Settings → VTpass |
| Monnify | …/webhooks/monnify | Events: transaction completion + disbursement. Sandbox now; set the live webhook when live keys arrive. **Topping up Monnify:** use the Fund account from Monnify → Balances → Fund Balance. The "wallet account number" in Settings → Monnify → Send to Bank is Monnify's internal number for the API, not a bank account: never send money to it (at Moniepoint the same digits belong to someone else). |
| Squad | …/webhooks/squad | IP whitelisting via Squad support |
| Nomba | …/webhooks/nomba | Events: payment_success, payout_success, payout_failed, payout_refund. IP whitelisted 21 Oct 2026. Live webhook needs its own signature key — the same key goes in Admin → Settings → Nomba. Technical details by email (docs@nomba.com), not WhatsApp |
| Flutterwave | …/webhooks/flutterwave | Set the webhook and whitelist the IP |

- Live keys: copy from the partner dashboard and paste into Admin → Settings → that partner (you type them; never into chat). Then Admin → 🚦 Go-live check.
- Test a partner after going live with a small real amount to your own account first (e.g. ₦100).
- StoreWatch connects to ZAPPI PAY with `ZAPPIPAY_API_URL=https://api.zappipay.com.ng/api` in StoreWatch's own hosting settings (a 503 "ZAPPI PAY isn't answering" there means it still points at the old Render address).

## Code help and pull requests (GitHub)

- The admin AI can **read** the code (backend on the server, frontend from GitHub) to explain things and find where errors come from. It never sees `.env`, keys or backups.
- When something should change it writes a **📝 Change request for Claude** — copy it to Claude, who builds a tested zip as usual.
- **Optional — AI pull requests** (off by default):
  1. GitHub → your picture → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
  2. Name `zappipay-admin-ai`, expiry 90 days, **Repository access: Only select repositories** → zappi-pay-backend and zappi-pay-frontend.
  3. **Permissions → Repository**: Contents **Read and write**, Pull requests **Read and write** (Metadata read is added automatically). Nothing else.
  4. Generate and copy the token (shown once). On the **VPS**: `cd /opt/zappi-pay-backend && nano .env` → add `GITHUB_TOKEN=…` and `CODE_PR_ENABLED=on` → save → `pm2 restart zappi-pay-api --update-env`.
  5. To switch it off: change to `CODE_PR_ENABLED=off` and restart; to block it completely, delete the token on GitHub.
- **Reviewing a pull request**: the Apply card's link → GitHub → **Files changed** (red = removed, green = added). Frontend: the Vercel bot comment has a **Preview** link — test the change there. If happy → **Merge pull request** → **Confirm**. Frontend goes live by itself; backend: update the server (Pushing an update, step 5). Not happy → **Close pull request** (nothing changes).
- After merging on GitHub, your computer's copy is behind: in **PowerShell** `cd $HOME\zappi-pay-backend; git pull` (and the same for zappi-pay-frontend) before copying a new zip from Claude.
- Money, wallet, payout, webhook, login and security changes: ask Claude to check the pull request before merging.

## Showing the app or taking screenshots

- Tick **🎭 Demo / screenshot mode** at the bottom of the admin menu. Names, phone numbers, account numbers, keys and test-money balances are hidden on every screen, and Server & Database disappears. Untick it when you're done (it's remembered per device).
- Still check the Audit Log and Security tab before showing them to anyone.

## When something is wrong

| Symptom | First check | Fix |
| --- | --- | --- |
| App says "can't reach server" | Uptime email, `curl -s https://api.zappipay.com.ng/api/health` | VPS: `pm2 status`, `pm2 logs zappi-pay-api --lines 50`, `pm2 restart zappi-pay-api` |
| Everything slow / login fails | Admin → 🗄️ Database; Neon console (limit reached?) | Upgrade Neon if the free limit is hit; wait for wake-up if just slow |
| VTpass purchases fail with 027 | VTpass dashboard → API settings → whitelisted IP | Add 107.173.6.63 and ask VTpass to approve |
| Deposits not credited | Admin → Pending Funding / Unmatched payments; the partner's webhook page | Correct webhook URL, partner on live mode, `pm2 logs` for webhook errors |
| Frontend build failed | Vercel → Deployments → Build Logs | Send the error; usually a one-line code fix |
| `git push` rejected | The message in PowerShell | `git pull` first, then push again (ask for help if it mentions conflicts) |
| ssh "connection refused/timed out" | RackNerd control panel | Server running? Reboot from the panel |

## Subscriptions and renewals

- Admin → **🧾 Subscriptions** lists every plan the app runs on (domain, VPS + fixed IP, Neon, Vercel, AI credits, email, cron, GitHub token, Google Play) with cost, period and next renewal date.
- Fill in the blanks from your receipts (Whogohost domain price and date, RackNerd renewal date, Anthropic credit top-ups) and press **Save**.
- You get an alert 14, 7, 3, 1 and 0 days before each renewal date, and daily once overdue. Renew the **domain** and the **VPS** first: if either lapses the whole app is offline, and a new VPS means a new IP to whitelist with VTpass, Monnify and Nomba.
- No passwords, keys or card numbers go on this page.

## Hidden menu items

- Admin menu items for switched-off features are hidden, and their pages show "switched off": Airtime to Cash (🧩 New features), Bank Transfers (Send to Bank off), Wrong transfers (Send money and Send to Bank both off), Pending Funding (no manual funding account on), Unmatched payments (bank funding off).
- Switch the feature back on and the menu item comes back. Nothing is deleted.

## Keeping Neon asleep (free plan)

- `npm test` never touches the real database: test/setup.js points it at a fake address and lib/prisma refuses to connect in tests.
- When nobody is using the app, background jobs run together once every 2 hours (once every 6 hours from midnight to 6am Lagos), so Neon can suspend in between. Change with QUIET_EVERY_MIN / QUIET_NIGHT_MIN in .env.
- Admin pages stop auto-refreshing after 10 minutes with no tap or key press, so an admin window left open doesn't keep the database awake.
- /api/health never touches the database: point uptime monitors (cron-job.org) at it. /api/status is cached 15 minutes when the app is quiet.
- In Neon → Computes, set the maximum compute size to 0.25 CU.

- Admin → Ledger defaults to **Real** lines; switch to **Test** or **All**. GET /api/admin/partner-modes feeds the admin partner banner.
- Demo mode hides: Profit panel, sandbox partner balances, Money check "Short by" / Difference, and the "AI assistant is off" card.

## Admin AI: plan codes, server logs and deploy check (owner only, read-only)

- **Did the update work?** Ask the admin AI "is the new code live?". It shows the running commit, start time, Node version and the self-check run 60 seconds after every start (database, VTpass /balance, switched-on payment partners' settings, /api/health). If the self-check fails you also get one alert.
- **Roll back** (only if the self-check failed and the app is broken), on the **VPS**: `cd /opt/zappi-pay-backend && git checkout PREVIOUS && pm2 restart zappi-pay-api` (PREVIOUS = the commit in the alert or from the AI). The server is then on an older commit, so the next update needs `git checkout main && git pull` first.
- **Errors:** ask the AI "show server errors from the last 30 minutes" instead of copying `pm2 logs`. It reads the PM2 log files (`~/.pm2/logs/zappi-pay-api-out.log` and `-error.log`, or the paths pm2 gives), last 200 lines by default (max 1000), with keys, passwords, BVN/NIN, emails, phone and account numbers masked. It never changes or deletes logs. The "since" filter works only when the log lines have times.
- **VTpass plan codes:** checked once a day after 6am. You're alerted (link: Orders) when VTpass removes a plan that a scheduled top-up, bill reminder, Pay-for-me link or plan correction still uses, with the closest replacement. Nothing changes by itself. Ask the AI "what plan codes changed?".
- These features added database tables: after pulling this update run `npx prisma db push` once on the VPS (see Pushing an update).

## Partner statements and release notes (owner only, read-only)

- **Check a statement:** export the transactions as CSV or Excel from the Nomba, Squad, Monnify or VTpass dashboard. In Admin → AI Assistant tap **📄 Add a partner statement**, choose the partner and the file, then ask "check this statement". The file is read on your device; only date, reference, amount, credit/debit and narration are sent (max 5,000 rows). It never credits anything: missing credits go through "Funding not showing?" or Unmatched payments.
- **What changed in an update:** after the server restarts on new code, ask the AI "what changed in the update?". It reads the commits since the previous version from the server's git history (saved at start) and writes a short note; if customers would notice, it offers a customer message as an Apply card. Nothing is sent without your tap.
- After pulling this update run `npx prisma db push` once (new columns on the deploy record).

## Compliance summary and partner follow-ups (owner only)

- **Compliance (SCUML / NFIU, partner due diligence):** Admin → 💰 Money check → 🧾 Compliance summary → pick the month → **Download CSV**. Thresholds (single funding ₦1,000,000, one day ₦5,000,000 by default) can be changed on the same card. Or ask the AI "compliance summary for October". It's a draft for you: nothing is filed or sent. Test orders and "Test account" customers are kept apart.
- **Partner follow-ups:** ask the AI "what's pending with partners?". Paste a partner's email or screenshot and it drafts the reply and offers a task update as an Apply card. Tasks also live on Admin → 🤝 Partners.
- After pulling this update run `npx prisma db push` once (two new settings for the thresholds).

## After Monnify went live: reset sandbox BVN checks (owner only)

- Admin → 🚦 Go-live check → **Reset BVN checks made before Monnify went live** → pick the cutoff date (default today) → type `RESET-KYC`. It clears the BVN/NIN check and removes the account numbers of everyone checked or given numbers on or before that date. Wallet balances, orders and history stay exactly as they are. Old numbers are remembered: a payment that still arrives on one lands in Unmatched payments.
- Customers then re-enter their BVN/NIN on the Wallet page and the real Monnify check runs. Tell them with a broadcast first (the AI can draft one).
- Download a backup first (Settings → 💾 Backups).

## AI money helpers (owner approves every action)

- Ask the AI: "who do the unmatched payments belong to?", "Monnify check for yesterday", "how long will the payout wallet last?", "show me last week's report", or paste a customer's bank receipt.
- Anything that moves money comes as an Apply card with a second "are you sure?". Nothing is sent or credited without your tap.
- Every morning the app checks Monnify's paid transfers for yesterday and alerts you if any weren't credited. Every Monday a weekly report email arrives (needs email alerts on; set `WEEKLY_REPORT=off` in `.env` to stop it).

## Let the AI propose code fixes (pull requests with automatic tests)

1. GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate. Repository access: only **zappi-pay-backend** and **zappi-pay-frontend**. Permissions: **Contents: Read and write**, **Pull requests: Read and write** (Metadata is added automatically). Fine-grained tokens have no "Checks" permission; test results are read because the repos are public. Copy the token (never paste it in the chat).
2. On the **VPS**, add two lines to `/opt/zappi-pay-backend/.env`: `GITHUB_TOKEN=` followed by the token, and `CODE_PR_ENABLED=on`. Optional: `AI_CODE_MODEL=` a stronger Claude model for code and error questions only.
3. `pm2 restart zappi-pay-api --update-env`
4. Ask the AI "is code access on?". From then on it can propose fixes as pull requests. Each one runs **Backend tests** / **Frontend build** on GitHub. Merge only when they pass, then run the commands the AI gives you (also written at the bottom of the pull request).
- The AI can never merge, deploy, or change `.env`, `package-lock.json` or the GitHub checks themselves.
- To switch it off: remove `CODE_PR_ENABLED=on` and restart with `--update-env`.

## AI providers: Gemini, Claude and OpenRouter

- **OpenRouter (backup):** Admin → Settings → AI Assistant → OpenRouter: paste the key (openrouter.ai → Keys, starts with `sk-or-`), set the two models (from openrouter.ai/models, one that supports tools), tap **Test OpenRouter**. Order by default: Gemini → Claude → OpenRouter. Add credits and a key credit limit on openrouter.ai. Optional: `OPENROUTER_API_KEY=` in `.env`.

- Admin → Settings → AI Assistant: paste the **Gemini API key** (aistudio.google.com → Get API key, starts with `AIza` or `AQ.`) and tap **Test Gemini**. Choose for the customer chat and for the admin/support assistant: **Gemini first, Claude if busy** (default) or **Claude first**.
- Fallback is automatic: if the first provider is busy, out of credit or failing (before any lookup ran), the other answers. A provider without a key is skipped.
- Optional: `GEMINI_API_KEY=` in `.env` instead of the screen (then `pm2 restart zappi-pay-api --update-env`).
- Set spending limits on both sides: Google Cloud billing budget for Gemini, console.anthropic.com for Claude, plus the app's monthly AI budget.


## ⚡ Quick video (Ad Studio)
- Admin → 🎨 Ad Studio → ⚡ Quick video: idea → AI lines → the phone/laptop records an ~18-second MP4 with its own QR tag (www.zappipay.com.ng/?vt=<tag>).
- Results in the same tab ("📊 Which videos worked"): visits, sign-ups, buyers, sales per video. Boost only the videos that bring buyers.
- No money moves. If the AI is off or over budget, the lines can still be typed by hand from "Write it myself".


## Neon compute: what keeps the database awake
- Neon's free plan counts compute only while the database is awake; it sleeps after 5 minutes with no queries.
- Awake: people using the app (jobs run at full pace for 15 minutes after any request), payment webhooks, and the quiet-time batch of background jobs (every 2 hours by day, 6 hours at night).
- The public status page (/api/status) and uptime monitors do NOT wake it while the app is quiet — they get the last answer from memory.
- Biggest saving: Neon console → Compute → set min and max to 0.25 CU, and "Suspend after" to 5 minutes.
- To change the quiet spacing: QUIET_EVERY_MIN / QUIET_NIGHT_MIN in .env, then pm2 restart zappi-pay-api --update-env.
