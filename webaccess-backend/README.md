# WebAccess Backend

Complete accessibility-compliance SaaS backend — site scanning, AI fixes, embeddable widget, statement generator, free public tools, Stripe billing.

Built for Railway deployment, but runs anywhere with Node 18+, Postgres, and (optionally) Redis.

## Stack

- Node.js + Express
- PostgreSQL (Railway provides `DATABASE_URL`)
- Redis (optional — falls back to in-process inline scanner if missing) (Railway provides `REDIS_URL`)
- Puppeteer + axe-core for WCAG scans
- Anthropic Claude API for AI alt text, ARIA labels, fix suggestions
- Stripe for subscriptions
- Nodemailer (SMTP) — works with EmailIt, SendGrid, anything SMTP

## Quick start

```bash
npm install
cp .env.example .env  # fill in DATABASE_URL etc
npm run migrate
npm run build:widget
npm start
```

## Deploy to Railway

1. Push this folder to GitHub.
2. New project → "Deploy from GitHub repo".
3. Add a Postgres plugin → `DATABASE_URL` auto-populates.
4. (Optional) Add Redis plugin → `REDIS_URL` auto-populates. Without Redis, scans run inline in the API process.
5. Set env vars from `.env.example` (most importantly: `JWT_SECRET`, `ANTHROPIC_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_*`, `SMTP_*`, `FRONTEND_URL`).
6. Railway auto-runs `node src/db/migrate.js && node src/server.js` (see `railway.json`).
7. After first deploy, configure your Stripe webhook to point at `https://<your-railway-url>/api/billing/webhook` with events `checkout.session.completed`, `customer.subscription.*`, `invoice.payment_succeeded`.

## API surface

| Route | What |
|-------|------|
| `/api/auth/*` | signup, login, refresh, forgot/reset, /me |
| `/api/sites/*` | sites CRUD, verify, widget config, analytics |
| `/api/scans/*` | start scan, list, get, violations, PDF report |
| `/api/ai/*` | alt text, ARIA labels, fix suggestions, bulk auto-alt |
| `/api/billing/*` | plans, checkout, portal, cancel, invoices (+ raw webhook) |
| `/api/statements/*` | accessibility statement generator |
| `/api/team/*` | invite, members, API keys |
| `/api/tools/*` | free public tools (contrast checker, quick scan, ADA checker, cost calc) |
| `/api/admin/*` | stats, users, orgs, audit logs (is_admin only) |
| `/v1/widget/*` | **public**: config, event, fixes — what the widget calls |
| `/widget.js` | served widget bundle (cached) |
| `/widget.css` | served widget styles |

## Widget install snippet

Once a site is created, fetch `GET /api/widget/snippet/:siteId` and the user installs:

```html
<script src="https://your-api-domain.com/widget.js" data-site-key="wa_xxxxxxxxxxxxxxxx" async></script>
```

The widget loads asynchronously, fetches its config from `/v1/widget/config?key=`, renders a floating accessibility button, and persists user state in localStorage per site key.

## Pricing tiers (built in)

| Plan | Price/mo | Sites | Max pages/scan |
|------|----------|-------|----------------|
| Free | $0 | 1 | 5 |
| Starter | $19 | 1 | 10 |
| Pro | $49 | 3 | 50 |
| Business | $149 | 10 | 200 |

Stripe Price IDs go in env vars: `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_BUSINESS`.

## Bootstrap admin

Sign up the first user, then in DB:
```sql
UPDATE users SET is_admin = TRUE WHERE email = 'you@yourdomain.com';
```

## Site verification

Three methods (any one succeeds):
1. **Widget callback** — once the widget loads and pings `/v1/widget/event` it auto-verifies (within 1 hour).
2. **Meta tag** — `<meta name="webaccess-verify" content="{token}">`.
3. **Script presence** — site_key appears in fetched HTML.

## Scaling notes

- For high volume, run a separate worker process: `node src/workers/scanWorker.js` and set `REDIS_URL`. Without Redis the API process scans inline (fine for a few sites).
- Puppeteer runs in single-process mode for low memory. For >50 concurrent scans, use a dedicated scanner service.
- Widget bundle is served from `/widget.js` and cached 5 min. Put a CDN in front for production.

## Local dev

```bash
docker run -d --name pg -p 5432:5432 -e POSTGRES_PASSWORD=dev postgres:16
DATABASE_URL=postgres://postgres:dev@localhost:5432/postgres npm run migrate
npm run dev
```

## License

Proprietary.
