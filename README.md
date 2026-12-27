# GOR Cemara

Court booking, a cash register and an owner report for a badminton hall. Players pick free hours on a board and pay at the desk, or by QRIS through the hall's own Midtrans account.

https://gor-cemara.vercel.app (the interface is in Indonesian)

![The booking board for one day: four courts, hourly prices, and one hour selected on court 2](docs/board.png)

GOR Cemara is not an existing hall. The app ships with four courts and no other records, so every booking, product and sale in it was entered by someone using it.

| Page | For | What it does |
| --- | --- | --- |
| `/` | Players | Pick one to three hours, up to 14 days ahead |
| `/bayar/:order` | Players | QR code, time left, and the result of the payment |
| `/booking` | Players | Look up or cancel a booking with its code and phone number |
| `/kasir` | Staff | Settle bookings, sell goods, see payments that must be returned |
| `/laporan` | Owner | Income per day, how full each hour is, best-selling goods |

Built with TypeScript, React, Fastify and PostgreSQL.

## QRIS payments

The integration follows the [Midtrans Core API documentation](https://docs.midtrans.com/reference/qris). It has been tested against a stand-in server written from those documents, not against a real Midtrans account. Try it in the sandbox before you take money with it. The public site has no keys, so it only offers payment at the desk.

To turn it on, use your own Midtrans account:

1. In the Midtrans dashboard, open Settings > Access Keys and copy the Server Key and the Signature Secret Key.
2. Set `MIDTRANS_SERVER_KEY`, `MIDTRANS_SIGNATURE_KEY` and `MIDTRANS_MODE` (`sandbox` or `production`).
3. Set the payment notification URL in the dashboard to `https://your-domain/api/payments/midtrans`.

Without keys the QRIS option is hidden. With only one of the two, the server refuses to start.

What happens to a payment:

- **The hours are held for 15 minutes.** The booking is saved first and the QR code is requested second. If Midtrans cannot be reached, the hours are released at once.
- **A notification is only a prompt.** The Midtrans signature covers the order number, status code and amount, but not the transaction status. After checking the signature, the server asks the status API and compares the amount with its own record.
- **Notifications can repeat or never arrive.** Settling locks the payment row, so five copies produce one sale. While the payment page is open, the server also asks for the status itself, at most every 8 seconds.
- **An expired hold is not given away on a guess.** The server first tells Midtrans to expire the order. If the answer is that it was just paid, the first player keeps the court. If there is no answer, the hours stay held.
- **Money can arrive late.** If the hours are still free, the booking is restored. If not, the payment appears in a "Perlu dikembalikan" (to be returned) list on the register, and staff mark it once the money is sent back.

The code is in [`midtrans.ts`](src/server/midtrans.ts) and [`payments.ts`](src/server/payments.ts).

The owner report can export QRIS sales as CSV ([`export.ts`](src/server/export.ts)). [Selisih](https://github.com/Nbilfr/selisih) recognises the file and matches it against the settlement report and the bank statement, using the Midtrans order id as the reference. QRIS taken at the desk has no reference, so Selisih matches those by amount and time.

## Two people, one court

The app never asks "is this hour free?" before saving, because two requests can both be told yes. The database refuses the overlap instead:

```sql
exclude using gist (
  court_id with =, play_date with =, int4range(start_hour, end_hour) with &&
) where (status <> 'cancelled')
```

The second request gets a `409`, and the board reloads.

Sales have a similar problem with double clicks. Each bill carries a `requestId`, and repeating it returns the first receipt. Settling the booking, reducing stock and recording the sale happen in one transaction.

## Running it

You need Node.js 24 or newer.

```sh
npm install
npm run build
npm start
```

Open http://localhost:4000. The staff login is in `.env.example`; copy that file to `.env` and change the password.

There is no database to install. By default the app uses PGlite, which is PostgreSQL running inside the Node process, and stores its data in `data/pg`. Set `DATABASE_URL` to use a PostgreSQL server.

For development, `npm run dev` serves the interface on http://localhost:5173.

To deploy on Vercel, connect a PostgreSQL database and set `STAFF_USERNAME` and `STAFF_PASSWORD`. The build creates the tables.

## Monitoring

The public site sends one trace per API request to [Telusur](https://telusur-ivory.vercel.app), where anyone can see it. A trace holds the method, route pattern, status code, duration and query names such as `SELECT bookings`. It never holds names, phone numbers, booking codes or IP addresses. See [`telemetry.ts`](src/server/telemetry.ts).

Your own copy sends nothing. To trace it, set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` and, if needed, `OTEL_EXPORTER_OTLP_TRACES_HEADERS`.

## Tests

```sh
npm test
npm run typecheck
```

The payment tests cover forged signatures, wrong amounts, repeated notifications, late payments, lost replies and Midtrans being down. They run on an in-memory PGlite, which has a single connection. They prove the constraint works, but not how it behaves under many parallel connections to a PostgreSQL server.

## Limits

- Refunds are recorded here but sent by hand, through the Midtrans dashboard or a transfer.
- Expired holds are cleaned up when someone books the same hours or opens the register. There is no background job.
- Phone numbers are not verified, and no messages are sent.
- Staff and owner share one login.
- Live board updates need a long-running server. On Vercel the board refreshes every 30 seconds instead.
- Login attempts are limited per process, so the limit is looser on Vercel.
