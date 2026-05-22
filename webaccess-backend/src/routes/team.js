const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { authRequired, ownerOrAdmin } = require('../middleware/auth');
const { validate, schemas } = require('../utils/validators');
const { randomToken } = require('../utils/hash');
const { sendEmail } = require('../services/emailService');

router.use(authRequired);

router.get('/members', async (req, res, next) => {
  try {
    if (!req.orgId) return res.json({ members: [] });
    const result = await query(`
      SELECT m.id, m.role, m.invited_email, m.invite_accepted, m.created_at,
             u.id as user_id, u.email, u.full_name, u.avatar_url
      FROM org_members m LEFT JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1 ORDER BY m.created_at ASC
    `, [req.orgId]);
    res.json({ members: result.rows });
  } catch (err) { next(err); }
});

router.post('/invite', ownerOrAdmin, validate(schemas.inviteMember), async (req, res, next) => {
  try {
    const { email, role } = req.body;
    // Check user exists
    const user = (await query('SELECT id FROM users WHERE email = $1', [email])).rows[0];
    if (user) {
      const existing = await query('SELECT 1 FROM org_members WHERE org_id = $1 AND user_id = $2', [req.orgId, user.id]);
      if (existing.rows[0]) return res.status(400).json({ error: 'Already a member' });
      await query('INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3)', [req.orgId, user.id, role]);
      sendEmail({ to: email, subject: `You've been added to ${req.org?.org_name || 'a workspace'}`, html: `<p>You've been added to a WebAccess workspace as ${role}. <a href="${process.env.FRONTEND_URL}">Log in</a> to access it.</p>` }).catch(() => {});
      return res.json({ success: true, status: 'added' });
    }
    // Otherwise create invitation
    const inviteToken = randomToken();
    await query(`
      INSERT INTO org_members (org_id, user_id, role, invited_email, invite_token, invite_accepted) 
      VALUES ($1, $1, $2, $3, $4, FALSE)
    `, [req.orgId, role, email, inviteToken]).catch(() => {});
    const inviteUrl = `${process.env.FRONTEND_URL}/auth/signup?invite=${inviteToken}&email=${encodeURIComponent(email)}`;
    sendEmail({ to: email, subject: `You're invited to WebAccess`, html: `<p>Click to accept: <a href="${inviteUrl}">${inviteUrl}</a></p>` }).catch(() => {});
    res.json({ success: true, status: 'invited' });
  } catch (err) { next(err); }
});

router.patch('/members/:id', ownerOrAdmin, async (req, res, next) => {
  try {
    const { role } = req.body;
    if (!['owner', 'admin', 'member'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
    await query('UPDATE org_members SET role = $1 WHERE id = $2 AND org_id = $3', [role, req.params.id, req.orgId]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.delete('/members/:id', ownerOrAdmin, async (req, res, next) => {
  try {
    await query('DELETE FROM org_members WHERE id = $1 AND org_id = $2', [req.params.id, req.orgId]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

// API keys
router.get('/api-keys', async (req, res, next) => {
  try {
    if (!req.orgId) return res.json({ keys: [] });
    const result = await query('SELECT id, name, key_prefix, last_used_at, revoked, created_at FROM api_keys WHERE org_id = $1 ORDER BY created_at DESC', [req.orgId]);
    res.json({ keys: result.rows });
  } catch (err) { next(err); }
});

router.post('/api-keys', ownerOrAdmin, async (req, res, next) => {
  try {
    const { generateApiKey } = require('../utils/hash');
    const { name } = req.body;
    const k = generateApiKey();
    const result = await query('INSERT INTO api_keys (org_id, name, key_prefix, key_hash) VALUES ($1, $2, $3, $4) RETURNING id', [req.orgId, name || 'API key', k.prefix, k.hash]);
    res.json({ id: result.rows[0].id, key: k.full, prefix: k.prefix, note: 'Save this key now — it will not be shown again' });
  } catch (err) { next(err); }
});

router.delete('/api-keys/:id', ownerOrAdmin, async (req, res, next) => {
  try {
    await query('UPDATE api_keys SET revoked = TRUE WHERE id = $1 AND org_id = $2', [req.params.id, req.orgId]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

module.exports = router;
