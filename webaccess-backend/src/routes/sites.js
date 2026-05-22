const express = require('express');
const router = express.Router();
const { query, getClient } = require('../db/pool');
const { authRequired } = require('../middleware/auth');
const { validate, schemas } = require('../utils/validators');
const { generateSiteKey, randomToken } = require('../utils/hash');

router.use(authRequired);

// List sites for current org
router.get('/', async (req, res, next) => {
  try {
    if (!req.orgId) return res.json({ sites: [] });
    const result = await query(`
      SELECT s.*, 
        (SELECT COUNT(*) FROM scans WHERE site_id = s.id) as scan_count,
        (SELECT MAX(created_at) FROM scans WHERE site_id = s.id) as last_scan_attempt
      FROM sites s WHERE org_id = $1 ORDER BY created_at DESC
    `, [req.orgId]);
    res.json({ sites: result.rows });
  } catch (err) { next(err); }
});

// Create site
router.post('/', validate(schemas.createSite), async (req, res, next) => {
  const client = await getClient();
  try {
    if (!req.orgId) return res.status(400).json({ error: 'No organization' });

    const planLimits = { free: 1, starter: 1, pro: 3, business: 10, enterprise: 999 };
    const limit = planLimits[req.org?.plan || 'free'] || 1;
    const count = await client.query('SELECT COUNT(*) FROM sites WHERE org_id = $1', [req.orgId]);
    if (parseInt(count.rows[0].count) >= limit) {
      return res.status(403).json({ error: `Plan limit reached (${limit} site${limit>1?'s':''}). Upgrade to add more.` });
    }

    const { name, url } = req.body;
    let domain;
    try {
      domain = new URL(url).hostname.replace(/^www\./, '');
    } catch (e) {
      return res.status(400).json({ error: 'Invalid URL' });
    }

    const siteKey = generateSiteKey();
    const verifyToken = randomToken(12);

    await client.query('BEGIN');
    const siteRes = await client.query(
      `INSERT INTO sites (org_id, name, url, domain, site_key, verification_token) 
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [req.orgId, name, url, domain, siteKey, verifyToken]
    );
    const site = siteRes.rows[0];

    await client.query(
      `INSERT INTO widget_configs (site_id, enabled_features) VALUES ($1, $2)`,
      [site.id, JSON.stringify(defaultFeatures())]
    );

    await client.query('COMMIT');
    res.json({ site });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally { client.release(); }
});

// Get single site (with config)
router.get('/:id', async (req, res, next) => {
  try {
    const result = await query(`
      SELECT s.*, w.position, w.primary_color, w.icon_size, w.language, 
             w.enabled_features, w.show_on_mobile, w.custom_css, w.hide_from_bots,
             w.statement_url, w.ai_fixes_enabled
      FROM sites s 
      LEFT JOIN widget_configs w ON w.site_id = s.id
      WHERE s.id = $1 AND s.org_id = $2
    `, [req.params.id, req.orgId]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Site not found' });
    res.json({ site: result.rows[0] });
  } catch (err) { next(err); }
});

// Update site
router.patch('/:id', validate(schemas.updateSite), async (req, res, next) => {
  try {
    const { name, url, active } = req.body;
    const result = await query(`
      UPDATE sites SET 
        name = COALESCE($1, name),
        url = COALESCE($2, url),
        active = COALESCE($3, active),
        updated_at = NOW()
      WHERE id = $4 AND org_id = $5 RETURNING *
    `, [name || null, url || null, active === undefined ? null : active, req.params.id, req.orgId]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Site not found' });
    res.json({ site: result.rows[0] });
  } catch (err) { next(err); }
});

// Delete site
router.delete('/:id', async (req, res, next) => {
  try {
    const result = await query('DELETE FROM sites WHERE id = $1 AND org_id = $2 RETURNING id', [req.params.id, req.orgId]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Site not found' });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// Regenerate site key
router.post('/:id/regenerate-key', async (req, res, next) => {
  try {
    const newKey = generateSiteKey();
    const result = await query('UPDATE sites SET site_key = $1 WHERE id = $2 AND org_id = $3 RETURNING site_key', [newKey, req.params.id, req.orgId]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Site not found' });
    res.json({ site_key: result.rows[0].site_key });
  } catch (err) { next(err); }
});

// Verify site ownership
router.post('/:id/verify', async (req, res, next) => {
  try {
    const site = (await query('SELECT * FROM sites WHERE id = $1 AND org_id = $2', [req.params.id, req.orgId])).rows[0];
    if (!site) return res.status(404).json({ error: 'Site not found' });

    // Verification methods:
    // 1. Widget loaded (preferred, automatic)
    // 2. DNS TXT record
    // 3. Meta tag

    // Check if widget has phoned home in the last hour
    const recent = await query(
      `SELECT 1 FROM widget_analytics WHERE site_id = $1 AND created_at > NOW() - INTERVAL '1 hour' LIMIT 1`,
      [site.id]
    );

    if (recent.rows[0]) {
      await query('UPDATE sites SET verified = TRUE, verification_method = $1 WHERE id = $2', ['widget', site.id]);
      return res.json({ verified: true, method: 'widget' });
    }

    // Fetch the site and check for meta tag
    try {
      const fetch = global.fetch || require('node:https').get;
      const resp = await global.fetch(site.url, { headers: { 'User-Agent': 'WebAccessVerifier/1.0' }, redirect: 'follow' });
      const html = await resp.text();
      if (html.includes(`name="webaccess-verify" content="${site.verification_token}"`) || 
          html.includes(`name='webaccess-verify' content='${site.verification_token}'`)) {
        await query('UPDATE sites SET verified = TRUE, verification_method = $1 WHERE id = $2', ['meta', site.id]);
        return res.json({ verified: true, method: 'meta' });
      }
      // Also check if widget script tag is present
      if (html.includes(site.site_key)) {
        await query('UPDATE sites SET verified = TRUE, verification_method = $1 WHERE id = $2', ['script', site.id]);
        return res.json({ verified: true, method: 'script' });
      }
      res.json({ verified: false, message: 'Verification token not found yet. Install the widget or add the meta tag and try again.' });
    } catch (e) {
      res.json({ verified: false, message: 'Could not fetch site: ' + e.message });
    }
  } catch (err) { next(err); }
});

// Get widget config
router.get('/:id/widget', async (req, res, next) => {
  try {
    const result = await query(`
      SELECT w.* FROM widget_configs w
      JOIN sites s ON s.id = w.site_id
      WHERE w.site_id = $1 AND s.org_id = $2
    `, [req.params.id, req.orgId]);
    res.json({ config: result.rows[0] || null });
  } catch (err) { next(err); }
});

// Update widget config
router.patch('/:id/widget', validate(schemas.widgetConfig), async (req, res, next) => {
  try {
    const owns = await query('SELECT 1 FROM sites WHERE id = $1 AND org_id = $2', [req.params.id, req.orgId]);
    if (!owns.rows[0]) return res.status(404).json({ error: 'Site not found' });

    const fields = ['position', 'primary_color', 'icon_size', 'language', 'show_on_mobile', 'custom_css', 'hide_from_bots', 'statement_url', 'ai_fixes_enabled'];
    const sets = [];
    const vals = [];
    let i = 1;
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        sets.push(`${f} = $${i++}`);
        vals.push(req.body[f]);
      }
    }
    if (req.body.enabled_features) {
      sets.push(`enabled_features = $${i++}`);
      vals.push(JSON.stringify(req.body.enabled_features));
    }
    if (sets.length === 0) return res.json({ success: true });
    sets.push('updated_at = NOW()');
    vals.push(req.params.id);
    const result = await query(`UPDATE widget_configs SET ${sets.join(', ')} WHERE site_id = $${i} RETURNING *`, vals);
    res.json({ config: result.rows[0] });
  } catch (err) { next(err); }
});

// Site analytics summary
router.get('/:id/analytics', async (req, res, next) => {
  try {
    const owns = await query('SELECT 1 FROM sites WHERE id = $1 AND org_id = $2', [req.params.id, req.orgId]);
    if (!owns.rows[0]) return res.status(404).json({ error: 'Site not found' });

    const summary = await query(`
      SELECT 
        COUNT(*) FILTER (WHERE event_type = 'pageview') as pageviews,
        COUNT(*) FILTER (WHERE event_type = 'widget_open') as widget_opens,
        COUNT(*) FILTER (WHERE event_type = 'feature_toggle') as feature_uses,
        COUNT(DISTINCT ip_hash) as unique_visitors
      FROM widget_analytics 
      WHERE site_id = $1 AND created_at > NOW() - INTERVAL '30 days'
    `, [req.params.id]);

    const byFeature = await query(`
      SELECT feature, COUNT(*) as count 
      FROM widget_analytics 
      WHERE site_id = $1 AND event_type = 'feature_toggle' AND created_at > NOW() - INTERVAL '30 days'
      GROUP BY feature ORDER BY count DESC LIMIT 10
    `, [req.params.id]);

    const trend = await query(`
      SELECT date_trunc('day', created_at) as day, 
        COUNT(*) FILTER (WHERE event_type = 'pageview') as pageviews,
        COUNT(*) FILTER (WHERE event_type = 'widget_open') as opens
      FROM widget_analytics 
      WHERE site_id = $1 AND created_at > NOW() - INTERVAL '30 days'
      GROUP BY day ORDER BY day
    `, [req.params.id]);

    res.json({ summary: summary.rows[0], byFeature: byFeature.rows, trend: trend.rows });
  } catch (err) { next(err); }
});

function defaultFeatures() {
  return [
    'text_size', 'line_height', 'letter_spacing', 'dyslexia_font', 'readable_font',
    'high_contrast', 'dark_mode', 'light_mode', 'monochrome', 'sepia',
    'highlight_links', 'highlight_headings', 'big_cursor', 'reading_guide',
    'pause_animations', 'mute_sounds', 'hide_images', 'text_to_speech',
    'keyboard_nav', 'screen_reader'
  ];
}

module.exports = router;
