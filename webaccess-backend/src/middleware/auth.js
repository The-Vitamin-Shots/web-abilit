const jwt = require('jsonwebtoken');
const { query } = require('../db/pool');

async function authRequired(req, res, next) {
  try {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'No token provided' });

    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET || 'dev-secret');
    } catch (e) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const user = await query('SELECT id, email, full_name, is_admin, email_verified FROM users WHERE id = $1', [payload.userId]);
    if (!user.rows[0]) return res.status(401).json({ error: 'User not found' });

    req.user = user.rows[0];

    // Load primary org membership
    const member = await query(`
      SELECT m.role, m.org_id, o.name as org_name, o.plan, o.subscription_status, o.stripe_customer_id, o.current_period_end
      FROM org_members m
      JOIN organizations o ON o.id = m.org_id
      WHERE m.user_id = $1
      ORDER BY m.created_at ASC
      LIMIT 1
    `, [user.rows[0].id]);

    if (member.rows[0]) {
      req.orgId = member.rows[0].org_id;
      req.orgRole = member.rows[0].role;
      req.org = member.rows[0];
    }

    next();
  } catch (err) {
    next(err);
  }
}

function adminRequired(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Admin only' });
  next();
}

function ownerOrAdmin(req, res, next) {
  if (!['owner', 'admin'].includes(req.orgRole)) return res.status(403).json({ error: 'Owner or admin only' });
  next();
}

module.exports = { authRequired, adminRequired, ownerOrAdmin };
