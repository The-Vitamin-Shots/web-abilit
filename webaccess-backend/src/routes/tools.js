const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { toolLimiter } = require('../middleware/rateLimit');
const { hashIp } = require('../utils/hash');
const { quickScan } = require('../services/scanner');
const { generateAltText, suggestContrastFix } = require('../services/aiService');

router.use(toolLimiter);

// Color contrast checker (algorithmic)
router.post('/contrast', async (req, res) => {
  try {
    const { foreground, background } = req.body;
    if (!foreground || !background) return res.status(400).json({ error: 'foreground and background required' });
    const fg = parseColor(foreground), bg = parseColor(background);
    if (!fg || !bg) return res.status(400).json({ error: 'Invalid color format. Use hex like #ff0000' });
    const ratio = contrastRatio(fg, bg);
    res.json({
      ratio: Math.round(ratio * 100) / 100,
      passes: {
        aa_normal: ratio >= 4.5,
        aa_large: ratio >= 3,
        aaa_normal: ratio >= 7,
        aaa_large: ratio >= 4.5,
      },
      rating: ratio >= 7 ? 'Excellent' : ratio >= 4.5 ? 'Good' : ratio >= 3 ? 'Fair' : 'Fail',
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// AI Contrast Fix
router.post('/contrast/fix', async (req, res) => {
  try {
    const { foreground, background } = req.body;
    if (!foreground || !background) return res.status(400).json({ error: 'foreground and background required' });
    const result = await suggestContrastFix(foreground, background);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Public alt text generator (light rate-limited)
router.post('/alt-text', async (req, res) => {
  try {
    const { imageUrl, context } = req.body;
    if (!imageUrl) return res.status(400).json({ error: 'imageUrl required' });
    const result = await generateAltText(imageUrl, context || '');
    if (!result.ok) return res.status(400).json({ error: result.error });
    
    await query('INSERT INTO tool_usage (tool_name, ip_hash, metadata) VALUES ($1, $2, $3)', ['alt-text', hashIp(req.ip), JSON.stringify({ url: imageUrl })]);
    res.json({ altText: result.altText });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Quick site scan (public)
router.post('/quick-scan', async (req, res) => {
  try {
    const { url, email } = req.body;
    if (!url) return res.status(400).json({ error: 'url required' });
    try { new URL(url); } catch { return res.status(400).json({ error: 'Invalid URL' }); }

    // Heavier rate limit per IP
    const ipHash = hashIp(req.ip);
    const recent = await query("SELECT COUNT(*) FROM tool_usage WHERE tool_name = 'quick-scan' AND ip_hash = $1 AND created_at > NOW() - INTERVAL '1 hour'", [ipHash]);
    if (parseInt(recent.rows[0].count) >= 3) {
      return res.status(429).json({ error: 'Free scan limit reached. Sign up for unlimited scans.' });
    }

    const result = await quickScan(url, 'AA');
    await query('INSERT INTO tool_usage (tool_name, ip_hash, email, metadata) VALUES ($1, $2, $3, $4)', ['quick-scan', ipHash, email || null, JSON.stringify({ url, score: result.score })]);

    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ADA Title II checker (simple heuristic + checklist scoring)
router.post('/ada-title-ii', async (req, res) => {
  try {
    const { entity_type, employee_count, has_website, has_mobile_app, services } = req.body;
    let applies = false, reasons = [];
    
    if (entity_type === 'state' || entity_type === 'local_government') {
      applies = true;
      reasons.push('State and local government entities are subject to ADA Title II.');
    }
    if (entity_type === 'public_school' || entity_type === 'public_university') {
      applies = true;
      reasons.push('Public educational institutions are covered under Title II.');
    }
    
    const deadline = employee_count > 50 ? 'April 24, 2026' : 'April 26, 2027';
    const wcagLevel = 'WCAG 2.1 Level AA';

    res.json({
      applies,
      reasons,
      compliance_deadline: applies ? deadline : null,
      required_standard: applies ? wcagLevel : null,
      next_steps: applies ? [
        `Conduct a WCAG 2.1 AA accessibility audit of your website${has_mobile_app ? ' and mobile app' : ''}`,
        'Create a remediation plan with timeline',
        'Publish an Accessibility Statement',
        'Train staff on accessibility requirements',
        'Implement continuous monitoring',
      ] : ['Title II likely does not apply, but voluntary compliance is recommended for accessibility.'],
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Accessibility cost calculator
router.post('/cost-calculator', async (req, res) => {
  try {
    const { pages, complexity, has_ecommerce, has_video, frequency } = req.body;
    const baseAuditCost = 2500 + (pages || 1) * 25 + (complexity === 'high' ? 5000 : complexity === 'medium' ? 2000 : 0);
    const ecomMultiplier = has_ecommerce ? 1.4 : 1;
    const videoCost = has_video ? 1500 : 0;
    const oneTime = Math.round(baseAuditCost * ecomMultiplier + videoCost);
    const monthlyMonitoring = pages > 100 ? 299 : pages > 20 ? 149 : 49;
    
    const webaccessSavings = Math.round(oneTime * 0.85);
    
    res.json({
      diy_one_time: oneTime,
      diy_monthly: monthlyMonitoring,
      webaccess_monthly: monthlyMonitoring < 50 ? 19 : monthlyMonitoring < 150 ? 49 : 149,
      annual_savings: webaccessSavings,
      breakdown: {
        initial_audit: oneTime,
        monitoring_year: monthlyMonitoring * 12,
      },
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// helpers
function parseColor(hex) {
  hex = (hex || '').trim();
  if (hex.startsWith('#')) hex = hex.slice(1);
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

function relLuminance({ r, g, b }) {
  const a = [r, g, b].map(c => {
    c = c / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722;
}

function contrastRatio(c1, c2) {
  const l1 = relLuminance(c1) + 0.05;
  const l2 = relLuminance(c2) + 0.05;
  return l1 > l2 ? l1 / l2 : l2 / l1;
}

module.exports = router;
