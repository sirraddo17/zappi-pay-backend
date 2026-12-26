# Database backups

`lib/backup.js` makes a full copy of every table (all 98 models), compresses it, locks it with
AES-256-GCM using the `BACKUP_PASSWORD` environment variable, and emails it every night (~2am
Lagos) to up to 3 addresses set in **Admin → Settings → 💾 Backups**. If the server was asleep at
2am it catches up when it wakes (any time a backup is over a day old). The owner can also
**Send a backup now** or **Download a backup** there. The Go-live check shows when the last one went out.

The password is **never stored in the app or the database**. Keep it somewhere safe (e.g. a
password manager). Without it, a backup can't be opened, and that's intentional.

## Set up (once)

1. Render → backend → **Environment** → add `BACKUP_PASSWORD` (12+ characters). Save, then redeploy.
2. Admin → Settings → 💾 Backups → add 1–3 emails → **Save emails** → **Send a backup now**.
3. Check the email arrived with a `zappipay-backup-YYYY-MM-DD.zpbak` attachment.

## Restore

Restore into a **new, empty** database (a new Neon branch is easiest). Never restore over the
live database unless you're sure.

```powershell
cd C:\Users\user\zappi-pay-backend
# 1. Point at the database to restore INTO, and create the tables
$env:DATABASE_URL="postgresql://...new database..."
npx prisma db push
# 2. Check the file opens (finds the newest .zpbak in Downloads, asks for the password, changes nothing)
node ops/restore-backup.js --check
# 3. Restore
node ops/restore-backup.js
```

Then point Render's `DATABASE_URL` at the restored database.

`--force` restores into a database that already has customers. Existing rows are kept, and only
missing ones are added.

**Test a restore once** (into a throwaway Neon branch) so you know it works before you need it.

## Database on the VPS (since Dec 2026)

The database runs on the VPS itself (PostgreSQL 18, database `zappipay`, local connections only), set up with
`ops/move-db.sh`. Neon is kept as an off-site copy (`BACKUP_DATABASE_URL`).

| Backup | When | Where |
| - | - | - |
| Hourly copy | every hour | `/var/backups/zappipay` on the VPS (24 hourly + 14 daily) |
| Neon copy | twice a day (02:20 and 14:20 Lagos) | the Neon `zappi-pay` project |
| Locked .zpbak email | nightly | your backup emails (as above) |

`bash ops/move-db.sh status` shows where the database is and the last copies (log: `/var/log/zappipay-db.log`).
`bash ops/move-db.sh back` points the app at Neon again.
