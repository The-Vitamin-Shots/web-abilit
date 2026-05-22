const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { authRequired } = require('../middleware/auth');
const { validate, schemas } = require('../utils/validators');
const { scanLimiter } = require('../middleware/rateLimit');
const { enqueueScan } = require('../workers/queue');

router.use(authRequired);

// Start a scan
router.post('/', scanLimiter, validate(schemas.startScan), async (req, res, next) => {
  try {
    const { siteId, maxPages, wcagLevel } = req.body;
    const site = (await query('SELECT * FROM sites WHERE id = $1 AND org_id = $2', [siteId, req.orgId])).rows[0];
    if (!site) return res.status(404).json({ error: 'Site not found' });

    const planLimits = { free: 5, starter: 10, pro: 50, business: 200, enterprise: 1000 };
    const limit = planLimits[req.org?.plan || 'free'] || 5;
    const effectiveMax = Math.min(maxPages || 5, limit);

    const scan = await query(`
      INSERT INTO scans (site_id, max_pages, wcag_level, scan_type) 
      VALUES ($1, $2, $3, 'manual') RETURNING *
    `, [siteId, effectiveMax, wcagLevel || 'AA']);

    await enqueueScan(scan.rows[0].id);
    res.json({ scan: scan.rows[0] });
  } catch (err) { next(err); }
});

// List scans
router.get('/', async (req, res, next) => {
  try {
    const { siteId, limit = 50 } = req.query;
    const params = [req.orgId];
    let q = `
      SELECT s.*, st.name as site_name, st.url as site_url 
      FROM scans s 
      JOIN sites st ON st.id = s.site_id 
      WHERE st.org_id = $1
    `;
    if (siteId) {
      params.push(siteId);
      q += ` AND s.site_id = $${params.length}`;
    }
    params.push(Math.min(parseInt(limit), 200));
    q += ` ORDER BY s.created_at DESC LIMIT $${params.length}`;
    const result = await query(q, params);
    res.json({ scans: result.rows });
  } catch (err) { next(err); }
});

// Get scan details
router.get('/:id', async (req, res, next) => {
  try {
    const scan = (await query(`
      SELECT s.*, st.name as site_name, st.url as site_url 
      FROM scans s JOIN sites st ON st.id = s.site_id 
      WHERE s.id = $1 AND st.org_id = $2
    `, [req.params.id, req.orgId])).rows[0];
    if (!scan) return res.status(404).json({ error: 'Scan not found' });

    const pages = (await query('SELECT * FROM scan_pages WHERE scan_id = $1 ORDER BY violations_count DESC', [req.params.id])).rows;
    res.json({ scan, pages });
  } catch (err) { next(err); }
});

// Get violations for a scan
router.get('/:id/violations', async (req, res, next) => {
  try {
    const { impact, status, ruleId, limit = 200, offset = 0 } = req.query;
    const ownsScan = await query(`
      SELECT 1 FROM scans s JOIN sites st ON st.id = s.site_id 
      WHERE s.id = $1 AND st.org_id = $2
    `, [req.params.id, req.orgId]);
    if (!ownsScan.rows[0]) return res.status(404).json({ error: 'Scan not found' });

    const params = [req.params.id];
    let q = 'SELECT * FROM violations WHERE scan_id = $1';
    if (impact) { params.push(impact); q += ` AND impact = $${params.length}`; }
    if (status) { params.push(status); q += ` AND status = $${params.length}`; }
    if (ruleId) { params.push(ruleId); q += ` AND rule_id = $${params.length}`; }
    params.push(Math.min(parseInt(limit), 500));
    params.push(parseInt(offset) || 0);
    q += ` ORDER BY 
      CASE impact 
        WHEN 'critical' THEN 1 
        WHEN 'serious' THEN 2 
        WHEN 'moderate' THEN 3 
        WHEN 'minor' THEN 4 
        ELSE 5 END 
      LIMIT $${params.length - 1} OFFSET $${params.length}`;
    const result = await query(q, params);

    const groupedSummary = (await query(`
      SELECT rule_id, impact, COUNT(*) as count, MIN(help) as help, MIN(help_url) as help_url, MIN(description) as description
      FROM violations WHERE scan_id = $1 GROUP BY rule_id, impact ORDER BY count DESC
    `, [req.params.id])).rows;

    res.json({ violations: result.rows, summary: groupedSummary });
  } catch (err) { next(err); }
});

// Update violation status (mark fixed/ignored)
router.patch('/violations/:id', async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!['open', 'fixed', 'ignored', 'wontfix'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const result = await query(`
      UPDATE violations v SET status = $1 
      FROM sites s WHERE v.id = $2 AND v.site_id = s.id AND s.org_id = $3 
      RETURNING v.*
    `, [status, req.params.id, req.orgId]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Violation not found' });
    res.json({ violation: result.rows[0] });
  } catch (err) { next(err); }
});

// Generate PDF report
router.get('/:id/report.pdf', async (req, res, next) => {
  try {
    const scan = (await query(`
      SELECT s.*, st.name as site_name, st.url as site_url, st.domain
      FROM scans s JOIN sites st ON st.id = s.site_id 
      WHERE s.id = $1 AND st.org_id = $2
    `, [req.params.id, req.orgId])).rows[0];
    if (!scan) return res.status(404).json({ error: 'Scan not found' });

    const violations = (await query(`
      SELECT rule_id, impact, COUNT(*) as count, MIN(help) as help, MIN(description) as description, MIN(help_url) as help_url
      FROM violations WHERE scan_id = $1 GROUP BY rule_id, impact ORDER BY 
      CASE impact WHEN 'critical' THEN 1 WHEN 'serious' THEN 2 WHEN 'moderate' THEN 3 ELSE 4 END, count DESC
    `, [req.params.id])).rows;

    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ size: 'A4', margin: 50 });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="accessibility-report-${scan.domain}-${scan.id.slice(0,8)}.pdf"`);
    doc.pipe(res);

    // Header
    doc.rect(0, 0, doc.page.width, 80).fill('#F1C349');
    doc.fillColor('#000').fontSize(22).text('Accessibility Audit Report', 50, 30);
    doc.fillColor('#000').fontSize(10).text('WebAccess.io', 50, 60);

    doc.y = 110;
    doc.fillColor('#000').fontSize(16).text(scan.site_name, { continued: false });
    doc.fontSize(11).fillColor('#666').text(scan.site_url);
    doc.moveDown();

    doc.fillColor('#000').fontSize(12);
    doc.text(`Scan Date: ${new Date(scan.completed_at || scan.created_at).toLocaleString()}`);
    doc.text(`WCAG Level: ${scan.wcag_level}`);
    doc.text(`Pages Scanned: ${scan.pages_scanned}`);
    doc.moveDown();

    // Score box
    const scoreColor = scan.compliance_score >= 90 ? '#10B981' : scan.compliance_score >= 70 ? '#F1C349' : '#EF4444';
    doc.rect(50, doc.y, 200, 80).fillAndStroke(scoreColor, scoreColor);
    doc.fillColor('#000').fontSize(40).text(`${scan.compliance_score}`, 60, doc.y - 70);
    doc.fontSize(12).text('/ 100 Compliance Score', 110, doc.y - 50);
    doc.moveDown(5);

    // Counts
    doc.fillColor('#000').fontSize(14).text('Violations by Severity', { underline: true });
    doc.moveDown(0.5);
    doc.fontSize(11);
    doc.fillColor('#DC2626').text(`Critical: ${scan.critical_count}`);
    doc.fillColor('#EA580C').text(`Serious: ${scan.serious_count}`);
    doc.fillColor('#CA8A04').text(`Moderate: ${scan.moderate_count}`);
    doc.fillColor('#0284C7').text(`Minor: ${scan.minor_count}`);
    doc.fillColor('#000');
    doc.moveDown();

    // Violations details
    doc.fontSize(14).text('Detailed Violations', { underline: true });
    doc.moveDown(0.5);

    violations.forEach((v) => {
      if (doc.y > doc.page.height - 100) doc.addPage();
      const impactColor = v.impact === 'critical' ? '#DC2626' : v.impact === 'serious' ? '#EA580C' : v.impact === 'moderate' ? '#CA8A04' : '#0284C7';
      doc.fillColor(impactColor).fontSize(11).text(`[${(v.impact || '').toUpperCase()}] ${v.rule_id} (${v.count} ${v.count == 1 ? 'instance' : 'instances'})`);
      doc.fillColor('#000').fontSize(10).text(v.description || v.help, { width: 500 });
      if (v.help_url) doc.fontSize(9).fillColor('#2563EB').text(v.help_url, { link: v.help_url });
      doc.fillColor('#000');
      doc.moveDown(0.5);
    });

    // Footer
    doc.addPage();
    doc.fontSize(10).fillColor('#666').text('Generated by WebAccess.io — making the web accessible to everyone.', 50, doc.page.height - 80, { align: 'center', width: doc.page.width - 100 });

    doc.end();
  } catch (err) { next(err); }
});

// Dashboard summary
router.get('/dashboard/summary', async (req, res, next) => {
  try {
    if (!req.orgId) return res.json({ summary: null });
    const summary = await query(`
      SELECT 
        COUNT(DISTINCT s.id) as sites,
        COUNT(DISTINCT sc.id) as total_scans,
        COALESCE(AVG(s.compliance_score), 0)::int as avg_score,
        SUM(s.total_violations) as total_violations
      FROM sites s LEFT JOIN scans sc ON sc.site_id = s.id
      WHERE s.org_id = $1
    `, [req.orgId]);

    const trend = await query(`
      SELECT date_trunc('day', sc.completed_at) as day, AVG(sc.compliance_score)::int as avg_score, SUM(sc.total_violations) as violations
      FROM scans sc JOIN sites s ON s.id = sc.site_id
      WHERE s.org_id = $1 AND sc.status = 'completed' AND sc.completed_at > NOW() - INTERVAL '30 days'
      GROUP BY day ORDER BY day
    `, [req.orgId]);

    const recent = await query(`
      SELECT sc.*, s.name as site_name, s.url as site_url, s.domain
      FROM scans sc JOIN sites s ON s.id = sc.site_id
      WHERE s.org_id = $1 ORDER BY sc.created_at DESC LIMIT 10
    `, [req.orgId]);

    res.json({ summary: summary.rows[0], trend: trend.rows, recent: recent.rows });
  } catch (err) { next(err); }
});

module.exports = router;
