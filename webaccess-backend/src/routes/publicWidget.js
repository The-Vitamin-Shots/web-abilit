const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { hashIp } = require('../utils/hash');

// Widget reads its config here (called from end-user browsers)
router.get('/config', async (req, res) => {
  try {
    const siteKey = req.query.key || req.headers['x-site-key'];
    if (!siteKey) return res.status(400).json({ error: 'Missing site key' });

    const result = await query(`
      SELECT s.id as site_id, s.domain, s.active, s.compliance_score,
             w.position, w.primary_color, w.icon_size, w.language, 
             w.enabled_features, w.show_on_mobile, w.custom_css, 
             w.hide_from_bots, w.statement_url, w.ai_fixes_enabled
      FROM sites s LEFT JOIN widget_configs w ON w.site_id = s.id
      WHERE s.site_key = $1 AND s.active = TRUE
    `, [siteKey]);

    const site = result.rows[0];
    if (!site) return res.status(404).json({ error: 'Site not found or inactive' });

    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({
      site_id: site.site_id,
      position: site.position || 'bottom-right',
      primary_color: site.primary_color || '#F1C349',
      icon_size: site.icon_size || 'medium',
      language: site.language || 'en',
      enabled_features: site.enabled_features || [],
      show_on_mobile: site.show_on_mobile !== false,
      custom_css: site.custom_css || '',
      hide_from_bots: site.hide_from_bots !== false,
      statement_url: site.statement_url || null,
      ai_fixes_enabled: site.ai_fixes_enabled !== false,
      compliance_score: site.compliance_score || 0,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Widget analytics ping
router.post('/event', async (req, res) => {
  try {
    const siteKey = req.query.key || req.headers['x-site-key'];
    if (!siteKey) return res.status(400).json({ error: 'Missing site key' });
    const { event_type, feature } = req.body || {};
    if (!event_type) return res.status(400).json({ error: 'event_type required' });

    const site = (await query('SELECT id FROM sites WHERE site_key = $1', [siteKey])).rows[0];
    if (!site) return res.status(404).json({ error: 'Site not found' });

    const ipHash = hashIp(req.ip);
    await query(
      `INSERT INTO widget_analytics (site_id, event_type, feature, user_agent, ip_hash) VALUES ($1, $2, $3, $4, $5)`,
      [site.id, event_type.slice(0, 50), feature ? feature.slice(0, 50) : null, (req.headers['user-agent'] || '').slice(0, 200), ipHash]
    );

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// AI fixes for the widget to apply at runtime (cached)
router.get('/fixes', async (req, res) => {
  try {
    const siteKey = req.query.key || req.headers['x-site-key'];
    if (!siteKey) return res.status(400).json({ error: 'Missing site key' });

    const site = (await query('SELECT id FROM sites WHERE site_key = $1', [siteKey])).rows[0];
    if (!site) return res.json({ fixes: [] });

    const fixes = await query(`
      SELECT fix_type, selector, original_value, fixed_value 
      FROM ai_fixes WHERE site_id = $1 AND approved = TRUE AND applied = TRUE
      LIMIT 500
    `, [site.id]);

    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ fixes: fixes.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
