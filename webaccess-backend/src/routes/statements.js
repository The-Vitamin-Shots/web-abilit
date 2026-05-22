const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { authRequired } = require('../middleware/auth');
const { validate, schemas } = require('../utils/validators');
const crypto = require('crypto');

// Public view first (no auth)
router.get('/public/:slug', async (req, res, next) => {
  try {
    const s = (await query('SELECT * FROM statements WHERE slug = $1 AND published = TRUE', [req.params.slug])).rows[0];
    if (!s) return res.status(404).json({ error: 'Not found' });
    res.json({ statement: s });
  } catch (err) { next(err); }
});

router.use(authRequired);

router.get('/', async (req, res, next) => {
  try {
    const result = await query('SELECT * FROM statements WHERE org_id = $1 ORDER BY created_at DESC', [req.orgId]);
    res.json({ statements: result.rows });
  } catch (err) { next(err); }
});

router.post('/', validate(schemas.statement), async (req, res, next) => {
  try {
    const { company_name, company_email, company_phone, company_address, conformance_level, standards, site_id } = req.body;
    const slug = crypto.randomBytes(8).toString('hex');
    const content = generateContent({ company_name, company_email, company_phone, company_address, conformance_level, standards });
    const result = await query(`
      INSERT INTO statements (org_id, site_id, slug, company_name, company_email, company_phone, company_address, conformance_level, standards, content)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *
    `, [req.orgId, site_id || null, slug, company_name, company_email, company_phone || null, company_address || null, conformance_level, standards || ['WCAG 2.2', 'ADA', 'Section 508'], JSON.stringify(content)]);
    res.json({ statement: result.rows[0] });
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const result = await query('SELECT * FROM statements WHERE id = $1 AND org_id = $2', [req.params.id, req.orgId]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json({ statement: result.rows[0] });
  } catch (err) { next(err); }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const fields = ['company_name', 'company_email', 'company_phone', 'company_address', 'conformance_level', 'published'];
    const sets = [], vals = [];
    let i = 1;
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        sets.push(`${f} = $${i++}`);
        vals.push(req.body[f]);
      }
    }
    if (sets.length === 0) return res.json({ success: true });
    sets.push('updated_at = NOW()');
    vals.push(req.params.id, req.orgId);
    const result = await query(`UPDATE statements SET ${sets.join(', ')} WHERE id = $${i++} AND org_id = $${i} RETURNING *`, vals);
    res.json({ statement: result.rows[0] });
  } catch (err) { next(err); }
});

router.delete('/:id', async (req, res, next) => {
  try {
    await query('DELETE FROM statements WHERE id = $1 AND org_id = $2', [req.params.id, req.orgId]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

function generateContent({ company_name, company_email, company_phone, company_address, conformance_level, standards }) {
  return {
    title: `Accessibility Statement for ${company_name}`,
    sections: [
      {
        heading: 'Our Commitment',
        body: `${company_name} is committed to ensuring digital accessibility for people with disabilities. We are continually improving the user experience for everyone and applying the relevant accessibility standards.`,
      },
      {
        heading: 'Conformance Status',
        body: `The Web Content Accessibility Guidelines (WCAG) defines requirements for designers and developers to improve accessibility for people with disabilities. It defines three levels of conformance: Level A, Level AA, and Level AAA. ${company_name} is partially conformant with WCAG 2.2 level ${conformance_level}. Partially conformant means that some parts of the content do not fully conform to the accessibility standard.`,
      },
      {
        heading: 'Standards & Regulations',
        body: `We strive to meet the following standards: ${(standards || []).join(', ')}.`,
      },
      {
        heading: 'Feedback',
        body: `We welcome your feedback on the accessibility of our website. Please let us know if you encounter accessibility barriers:\n\nEmail: ${company_email}${company_phone ? `\nPhone: ${company_phone}` : ''}${company_address ? `\nAddress: ${company_address}` : ''}\n\nWe try to respond to feedback within 5 business days.`,
      },
      {
        heading: 'Assessment Approach',
        body: `${company_name} assessed the accessibility of this website by self-evaluation using automated tools (WebAccess.io) and manual review.`,
      },
      {
        heading: 'Date',
        body: `This statement was created on ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}.`,
      },
    ],
  };
}

module.exports = router;
