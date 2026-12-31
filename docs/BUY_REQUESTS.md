# ZAPPI PAY: airtime and data asked for by another app (Oreh)

A partner app can **ask** for airtime or data. The person opens the request in
ZAPPI PAY and pays from their own wallet with their own PIN. The partner key
can only create requests and read their status.

**Connect:** Admin → New features → "Apps that can ask for airtime and data".
Copy the API key (`zpb_live_…`) and the signing secret (`whsec_…`). They show once.

| Call | What it does |
| --- | --- |
| `GET /api/partner/ping` | Checks the key |
| `POST /api/partner/buy-requests` | `{ reference, service: "AIRTIME" or "DATA", phone, network?, amount? (airtime), returnUrl? }` gives `{ request: { status: "OPEN", approveUrl, … } }`. The same reference gives the same request. |
| `GET /api/partner/buy-requests/:id or :reference` | Status: `OPEN`, `PROCESSING`, `DONE`, `FAILED` (refunded), `CANCELLED`, `EXPIRED` |

Send `Authorization: Bearer <key>`. `returnUrl` must be on the partner's own website.

**Results** are posted to the partner's address with `X-ZappiPay-Signature`
(HMAC-SHA256 of the raw body, hex). A result can get lost, so also ask for the status.

**Paid once:** the request is used up in the same database transaction that
takes the money (`take()` in `lib/buyRequests.js`).

**After pulling this update** run `npx prisma db push` before restarting: it adds
two tables and one switch, and changes nothing that exists.
