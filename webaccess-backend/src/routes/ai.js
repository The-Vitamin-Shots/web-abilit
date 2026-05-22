const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { authRequired } = require('../middleware/auth');
const { validate, schemas } = require('../utils/validators');
const { generateAltText, generateAriaLabel, suggestFix } = require('../services/aiService');

router.use(authRequired);

// Generate alt text for an image
router.post('/alt-text', validate(schemas.altText), async (req, res, next) => {
  try {
    const { imageUrl, context } = req.body;
    const result = await generateAltText(imageUrl, context || '');
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ altText: result.altText });
  } catch (err) { next(err); }
});

// Bulk alt text for a site (scans page, finds images without alt, generates)
router.post('/sites/:siteId/auto-alt', async (req, res, next) => {
  try {
    const site = (await query('SELECT * FROM sites WHERE id = $1 AND org_id = $2', [req.params.siteId, req.orgId])).rows[0];
    if (!site) return res.status(404).json({ error: 'Site not found' });

    // Find image-alt violations from latest scan
    const latestScan = (await query('SELECT id FROM scans WHERE site_id = $1 AND status = $2 ORDER BY created_at DESC LIMIT 1', [site.id, 'completed'])).rows[0];
    if (!latestScan) return res.status(400).json({ error: 'Run a scan first' });

    const imgViolations = (await query(`
      SELECT id, element_html, element_selector FROM violations 
      WHERE scan_id = $1 AND rule_id IN ('image-alt', 'input-image-alt', 'role-img-alt') AND status = 'open' 
      LIMIT 50
    `, [latestScan.id])).rows;

    const results = [];
    for (const v of imgViolations) {
      const srcMatch = (v.element_html || '').match(/src=["']([^"']+)["']/);
      if (!srcMatch) continue;
      let imgUrl = srcMatch[1];
      if (imgUrl.startsWith('//')) imgUrl = 'https:' + imgUrl;
      if (imgUrl.startsWith('/')) imgUrl = site.url.replace(/\/$/, '') + imgUrl;

      const r = await generateAltText(imgUrl);
      if (r.ok) {
        const fix = await query(`
          INSERT INTO ai_fixes (site_id, violation_id, fix_type, selector, original_value, fixed_value, confidence) 
          VALUES ($1, $2, 'alt_text', $3, '', $4, 0.9) RETURNING *
        `, [site.id, v.id, v.element_selector, r.altText]);
        await query('UPDATE violations SET ai_fix_id = $1 WHERE id = $2', [fix.rows[0].id, v.id]);
        results.push({ selector: v.element_selector, altText: r.altText });
      }
    }
    res.json({ generated: results.length, fixes: results });
  } catch (err) { next(err); }
});

// Suggest fix for a violation
router.post('/violations/:id/suggest', async (req, res, next) => {
  try {
    const v = (await query(`
      SELECT v.* FROM violations v JOIN sites s ON s.id = v.site_id 
      WHERE v.id = $1 AND s.org_id = $2
    `, [req.params.id, req.orgId])).rows[0];
    if (!v) return res.status(404).json({ error: 'Violation not found' });

    const result = await suggestFix(v);
    res.json(result);
  } catch (err) { next(err); }
});

// List AI fixes for a site
router.get('/sites/:siteId/fixes', async (req, res, next) => {
  try {
    const owns = await query('SELECT 1 FROM sites WHERE id = $1 AND org_id = $2', [req.params.siteId, req.orgId]);
    if (!owns.rows[0]) return res.status(404).json({ error: 'Site not found' });
    const fixes = await query('SELECT * FROM ai_fixes WHERE site_id = $1 ORDER BY created_at DESC LIMIT 200', [req.params.siteId]);
    res.json({ fixes: fixes.rows });
  } catch (err) { next(err); }
});

// Approve/disable a fix
router.patch('/fixes/:id', async (req, res, next) => {
  try {
    const { approved, applied } = req.body;
    const result = await query(`
      UPDATE ai_fixes f SET 
        approved = COALESCE($1, approved),
        applied = COALESCE($2, applied) 
      FROM sites s WHERE f.id = $3 AND f.site_id = s.id AND s.org_id = $4 
      RETURNING f.*
    `, [approved === undefined ? null : approved, applied === undefined ? null : applied, req.params.id, req.orgId]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Fix not found' });
    res.json({ fix: result.rows[0] });
  } catch (err) { next(err); }
});

module.exports = router;
