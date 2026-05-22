const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { authRequired, adminRequired } = require('../middleware/auth');

router.use(authRequired, adminRequired);

router.get('/stats', async (req, res, next) => {
  try {
    const stats = await query(`
      SELECT 
        (SELECT COUNT(*) FROM users) as users,
        (SELECT COUNT(*) FROM organizations) as orgs,
        (SELECT COUNT(*) FROM sites) as sites,
        (SELECT COUNT(*) FROM scans) as scans,
        (SELECT COUNT(*) FROM scans WHERE created_at > NOW() - INTERVAL '24 hours') as scans_24h,
        (SELECT COUNT(*) FROM violations) as violations,
        (SELECT COUNT(*) FROM organizations WHERE plan != 'free') as paying_orgs
    `);
    res.json({ stats: stats.rows[0] });
  } catch (err) { next(err); }
});

router.get('/users', async (req, res, next) => {
  try {
    const { search, limit = 100, offset = 0 } = req.query;
    const params = [];
    let q = 'SELECT id, email, full_name, is_admin, email_verified, created_at, last_login_at FROM users';
    if (search) {
      params.push(`%${search}%`);
      q += ` WHERE email ILIKE $${params.length} OR full_name ILIKE $${params.length}`;
    }
    params.push(Math.min(parseInt(limit), 500));
    params.push(parseInt(offset) || 0);
    q += ` ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;
    const result = await query(q, params);
    res.json({ users: result.rows });
  } catch (err) { next(err); }
});

router.get('/orgs', async (req, res, next) => {
  try {
    const result = await query(`
      SELECT o.*, 
        (SELECT COUNT(*) FROM sites WHERE org_id = o.id) as site_count,
        (SELECT COUNT(*) FROM org_members WHERE org_id = o.id) as member_count
      FROM organizations o ORDER BY o.created_at DESC LIMIT 200
    `);
    res.json({ orgs: result.rows });
  } catch (err) { next(err); }
});

router.patch('/orgs/:id/plan', async (req, res, next) => {
  try {
    const { plan, status } = req.body;
    await query('UPDATE organizations SET plan = COALESCE($1, plan), subscription_status = COALESCE($2, subscription_status) WHERE id = $3', [plan || null, status || null, req.params.id]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.patch('/users/:id', async (req, res, next) => {
  try {
    const { is_admin, email_verified } = req.body;
    await query('UPDATE users SET is_admin = COALESCE($1, is_admin), email_verified = COALESCE($2, email_verified) WHERE id = $3',
      [is_admin === undefined ? null : is_admin, email_verified === undefined ? null : email_verified, req.params.id]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.get('/audit-logs', async (req, res, next) => {
  try {
    const result = await query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 500');
    res.json({ logs: result.rows });
  } catch (err) { next(err); }
});

router.get('/scans/recent', async (req, res, next) => {
  try {
    const result = await query(`
      SELECT s.*, st.url, st.name as site_name, o.name as org_name
      FROM scans s 
      JOIN sites st ON st.id = s.site_id 
      JOIN organizations o ON o.id = st.org_id
      ORDER BY s.created_at DESC LIMIT 100
    `);
    res.json({ scans: result.rows });
  } catch (err) { next(err); }
});

module.exports = router;
