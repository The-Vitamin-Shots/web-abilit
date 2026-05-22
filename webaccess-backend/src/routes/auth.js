const express = require('express');
const router = express.Router();
const { query, getClient } = require('../db/pool');
const { hashPassword, verifyPassword, randomToken, slugify } = require('../utils/hash');
const { issueTokens, verifyRefresh } = require('../utils/jwt');
const { authRequired } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimit');
const { validate, schemas } = require('../utils/validators');
const { sendEmail } = require('../services/emailService');

router.post('/signup', authLimiter, validate(schemas.signup), async (req, res, next) => {
  const client = await getClient();
  try {
    const { email, password, fullName, orgName } = req.body;

    const existing = await client.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows[0]) return res.status(409).json({ error: 'Email already registered' });

    await client.query('BEGIN');

    const passwordHash = await hashPassword(password);
    const verificationToken = randomToken();

    const userRes = await client.query(
      `INSERT INTO users (email, password_hash, full_name, verification_token) VALUES ($1, $2, $3, $4) RETURNING id, email, full_name, is_admin`,
      [email, passwordHash, fullName || null, verificationToken]
    );
    const user = userRes.rows[0];

    const baseSlug = slugify(orgName || email.split('@')[0]);
    let slug = baseSlug;
    let suffix = 0;
    while ((await client.query('SELECT 1 FROM organizations WHERE slug = $1', [slug])).rows[0]) {
      suffix++;
      slug = `${baseSlug}-${suffix}`;
    }

    const orgRes = await client.query(
      `INSERT INTO organizations (name, slug, plan, subscription_status, trial_ends_at) 
       VALUES ($1, $2, 'free', 'trialing', NOW() + INTERVAL '14 days') RETURNING id`,
      [orgName || (fullName ? `${fullName}'s workspace` : email.split('@')[0] + "'s workspace"), slug]
    );

    await client.query(
      `INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [orgRes.rows[0].id, user.id]
    );

    await client.query('COMMIT');

    // Fire-and-forget welcome email
    sendEmail({
      to: email,
      subject: 'Welcome to WebAccess — let\'s make the web accessible',
      html: welcomeEmail(fullName || email.split('@')[0], verificationToken),
    }).catch(() => {});

    const tokens = issueTokens(user.id);
    res.json({ user, ...tokens });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

router.post('/login', authLimiter, validate(schemas.login), async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const result = await query('SELECT id, email, full_name, password_hash, is_admin, email_verified FROM users WHERE email = $1', [email]);
    const user = result.rows[0];
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

    await query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);

    delete user.password_hash;
    const tokens = issueTokens(user.id);
    res.json({ user, ...tokens });
  } catch (err) {
    next(err);
  }
});

router.post('/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(400).json({ error: 'No refresh token' });
    const payload = verifyRefresh(refreshToken);
    const tokens = issueTokens(payload.userId);
    res.json(tokens);
  } catch (e) {
    res.status(401).json({ error: 'Invalid refresh token' });
  }
});

router.post('/forgot-password', authLimiter, validate(schemas.forgotPassword), async (req, res, next) => {
  try {
    const { email } = req.body;
    const user = (await query('SELECT id, full_name FROM users WHERE email = $1', [email])).rows[0];
    // Always return success to prevent email enumeration
    if (user) {
      const token = randomToken();
      await query('UPDATE users SET reset_token = $1, reset_token_expires = NOW() + INTERVAL \'1 hour\' WHERE id = $2', [token, user.id]);
      const resetUrl = `${process.env.FRONTEND_URL || 'https://app.example.com'}/auth/reset?token=${token}`;
      sendEmail({
        to: email,
        subject: 'Reset your WebAccess password',
        html: `<p>Hi ${user.full_name || ''},</p><p>Click below to reset your password (link expires in 1 hour):</p><p><a href="${resetUrl}" style="background:#F1C349;color:#000;padding:12px 20px;text-decoration:none;border-radius:6px;font-weight:600">Reset Password</a></p><p>Or copy: ${resetUrl}</p>`,
      }).catch(() => {});
    }
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.post('/reset-password', authLimiter, validate(schemas.resetPassword), async (req, res, next) => {
  try {
    const { token, password } = req.body;
    const user = (await query('SELECT id FROM users WHERE reset_token = $1 AND reset_token_expires > NOW()', [token])).rows[0];
    if (!user) return res.status(400).json({ error: 'Invalid or expired reset token' });
    const hash = await hashPassword(password);
    await query('UPDATE users SET password_hash = $1, reset_token = NULL, reset_token_expires = NULL WHERE id = $2', [hash, user.id]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.get('/verify-email', async (req, res, next) => {
  try {
    const { token } = req.query;
    if (!token) return res.status(400).json({ error: 'Missing token' });
    const result = await query('UPDATE users SET email_verified = TRUE, verification_token = NULL WHERE verification_token = $1 RETURNING id', [token]);
    if (!result.rows[0]) return res.status(400).json({ error: 'Invalid token' });
    res.redirect(`${process.env.FRONTEND_URL || ''}/auth/verified`);
  } catch (err) { next(err); }
});

router.get('/me', authRequired, async (req, res) => {
  res.json({ user: req.user, org: req.org, role: req.orgRole });
});

router.patch('/me', authRequired, async (req, res, next) => {
  try {
    const { fullName, avatarUrl } = req.body;
    const result = await query(
      'UPDATE users SET full_name = COALESCE($1, full_name), avatar_url = COALESCE($2, avatar_url), updated_at = NOW() WHERE id = $3 RETURNING id, email, full_name, avatar_url, is_admin',
      [fullName || null, avatarUrl || null, req.user.id]
    );
    res.json({ user: result.rows[0] });
  } catch (err) { next(err); }
});

router.post('/change-password', authRequired, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!newPassword || newPassword.length < 8) return res.status(400).json({ error: 'New password must be 8+ chars' });
    const user = (await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id])).rows[0];
    const ok = await verifyPassword(currentPassword, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Current password incorrect' });
    const hash = await hashPassword(newPassword);
    await query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

function welcomeEmail(name, verifyToken) {
  const verifyUrl = `${process.env.APP_URL || ''}/api/auth/verify-email?token=${verifyToken}`;
  return `
    <div style="font-family:-apple-system,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1a1a1a">
      <div style="background:#F1C349;padding:24px;border-radius:8px;margin-bottom:24px">
        <h1 style="margin:0;color:#000;font-size:24px">Welcome to WebAccess, ${name}!</h1>
      </div>
      <p>You're all set to start making the web accessible.</p>
      <p>Here's what to do next:</p>
      <ol>
        <li>Add your first website</li>
        <li>Install our one-line widget</li>
        <li>Run your first accessibility scan</li>
      </ol>
      <p style="margin:24px 0"><a href="${verifyUrl}" style="background:#F1C349;color:#000;padding:12px 20px;text-decoration:none;border-radius:6px;font-weight:600;display:inline-block">Verify Email</a></p>
      <p style="color:#666;font-size:14px">— Alexa from WebAccess</p>
    </div>
  `;
}

module.exports = router;
