const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { authRequired, ownerOrAdmin } = require('../middleware/auth');

let stripe = null;
function getStripe() {
  if (stripe) return stripe;
  if (!process.env.STRIPE_SECRET_KEY) return null;
  stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
  return stripe;
}

const PLANS = {
  free: { name: 'Free', price: 0, sites: 1, pageviews: 1000, scans_per_month: 1 },
  starter: { name: 'Starter', price: 19, priceId: () => process.env.STRIPE_PRICE_STARTER, sites: 1, pageviews: 10000, scans_per_month: 30 },
  pro: { name: 'Pro', price: 49, priceId: () => process.env.STRIPE_PRICE_PRO, sites: 3, pageviews: 100000, scans_per_month: 100 },
  business: { name: 'Business', price: 149, priceId: () => process.env.STRIPE_PRICE_BUSINESS, sites: 10, pageviews: 1000000, scans_per_month: 500 },
};

router.get('/plans', (req, res) => {
  res.json({ plans: Object.entries(PLANS).map(([id, p]) => ({ id, ...p, priceId: p.priceId ? p.priceId() : null })) });
});

router.get('/current', authRequired, async (req, res, next) => {
  try {
    if (!req.orgId) return res.json({ plan: 'free', status: 'inactive' });
    const org = (await query('SELECT plan, subscription_status, stripe_customer_id, stripe_subscription_id, current_period_end, trial_ends_at FROM organizations WHERE id = $1', [req.orgId])).rows[0];
    res.json({ ...org, plan_details: PLANS[org.plan] || PLANS.free });
  } catch (err) { next(err); }
});

router.post('/checkout', authRequired, ownerOrAdmin, async (req, res, next) => {
  try {
    const s = getStripe();
    if (!s) return res.status(503).json({ error: 'Billing not configured' });
    const { plan } = req.body;
    if (!PLANS[plan] || !PLANS[plan].priceId || !PLANS[plan].priceId()) {
      return res.status(400).json({ error: 'Invalid plan' });
    }

    const org = (await query('SELECT stripe_customer_id FROM organizations WHERE id = $1', [req.orgId])).rows[0];

    let customerId = org.stripe_customer_id;
    if (!customerId) {
      const customer = await s.customers.create({
        email: req.user.email,
        name: req.user.full_name || req.user.email,
        metadata: { org_id: req.orgId, user_id: req.user.id },
      });
      customerId = customer.id;
      await query('UPDATE organizations SET stripe_customer_id = $1 WHERE id = $2', [customerId, req.orgId]);
    }

    const session = await s.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: PLANS[plan].priceId(), quantity: 1 }],
      success_url: `${process.env.FRONTEND_URL}/billing?success=true&plan=${plan}`,
      cancel_url: `${process.env.FRONTEND_URL}/billing?canceled=true`,
      metadata: { org_id: req.orgId, plan },
      subscription_data: { metadata: { org_id: req.orgId, plan } },
      allow_promotion_codes: true,
    });
    res.json({ url: session.url });
  } catch (err) { next(err); }
});

router.post('/portal', authRequired, ownerOrAdmin, async (req, res, next) => {
  try {
    const s = getStripe();
    if (!s) return res.status(503).json({ error: 'Billing not configured' });
    const org = (await query('SELECT stripe_customer_id FROM organizations WHERE id = $1', [req.orgId])).rows[0];
    if (!org.stripe_customer_id) return res.status(400).json({ error: 'No billing account yet' });

    const portal = await s.billingPortal.sessions.create({
      customer: org.stripe_customer_id,
      return_url: `${process.env.FRONTEND_URL}/billing`,
    });
    res.json({ url: portal.url });
  } catch (err) { next(err); }
});

router.post('/cancel', authRequired, ownerOrAdmin, async (req, res, next) => {
  try {
    const s = getStripe();
    if (!s) return res.status(503).json({ error: 'Billing not configured' });
    const org = (await query('SELECT stripe_subscription_id FROM organizations WHERE id = $1', [req.orgId])).rows[0];
    if (!org.stripe_subscription_id) return res.status(400).json({ error: 'No active subscription' });
    await s.subscriptions.update(org.stripe_subscription_id, { cancel_at_period_end: true });
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.get('/invoices', authRequired, async (req, res, next) => {
  try {
    if (!req.orgId) return res.json({ invoices: [] });
    const invoices = await query('SELECT * FROM invoices WHERE org_id = $1 ORDER BY created_at DESC LIMIT 100', [req.orgId]);
    res.json({ invoices: invoices.rows });
  } catch (err) { next(err); }
});

// Stripe webhook - registered separately in server.js with raw body parser
async function webhookHandler(req, res) {
  const s = getStripe();
  if (!s) return res.status(503).send('not configured');
  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = s.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature error:', err.message);
    return res.status(400).send(`Webhook error: ${err.message}`);
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const orgId = session.metadata?.org_id;
        const plan = session.metadata?.plan;
        if (orgId && session.subscription) {
          await query(`UPDATE organizations SET plan = $1, stripe_subscription_id = $2, subscription_status = 'active' WHERE id = $3`,
            [plan, session.subscription, orgId]);
        }
        break;
      }
      case 'customer.subscription.updated':
      case 'customer.subscription.created': {
        const sub = event.data.object;
        const orgId = sub.metadata?.org_id;
        const plan = sub.metadata?.plan;
        if (orgId) {
          await query(`UPDATE organizations SET 
            subscription_status = $1, 
            current_period_end = to_timestamp($2),
            plan = COALESCE($3, plan)
            WHERE id = $4`,
            [sub.status, sub.current_period_end, plan, orgId]);
        }
        break;
      }
      case 'customer.subscription.deleted': {
        const sub = event.data.object;
        const orgId = sub.metadata?.org_id;
        if (orgId) {
          await query(`UPDATE organizations SET plan = 'free', subscription_status = 'canceled', stripe_subscription_id = NULL WHERE id = $1`, [orgId]);
        }
        break;
      }
      case 'invoice.paid':
      case 'invoice.payment_succeeded': {
        const inv = event.data.object;
        const customer = inv.customer;
        const org = (await query('SELECT id FROM organizations WHERE stripe_customer_id = $1', [customer])).rows[0];
        if (org) {
          await query(`
            INSERT INTO invoices (org_id, stripe_invoice_id, amount_cents, currency, status, invoice_pdf, hosted_invoice_url, paid_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
            ON CONFLICT (stripe_invoice_id) DO UPDATE SET status = EXCLUDED.status, paid_at = NOW()
          `, [org.id, inv.id, inv.amount_paid, inv.currency, 'paid', inv.invoice_pdf, inv.hosted_invoice_url]);
        }
        break;
      }
    }
    res.json({ received: true });
  } catch (err) {
    console.error('Webhook processing error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = { router, webhookHandler };
