const express = require('express');
const router = express.Router();
const { query } = require('../db/pool');
const { authRequired } = require('../middleware/auth');

router.use(authRequired);

// Get installation snippet for a site
router.get('/snippet/:siteId', async (req, res, next) => {
  try {
    const site = (await query('SELECT site_key, domain, verification_token FROM sites WHERE id = $1 AND org_id = $2', [req.params.siteId, req.orgId])).rows[0];
    if (!site) return res.status(404).json({ error: 'Site not found' });

    const base = process.env.WIDGET_CDN_URL || process.env.APP_URL || 'https://api.webaccess.io';
    const scriptSnippet = `<script src="${base}/widget.js" data-site-key="${site.site_key}" async></script>`;
    const metaSnippet = `<meta name="webaccess-verify" content="${site.verification_token}">`;

    res.json({
      site_key: site.site_key,
      script: scriptSnippet,
      meta_verify: metaSnippet,
      gtm_html: scriptSnippet,
      wordpress_instructions: 'Add the script tag to your theme\'s header.php or use a header script plugin.',
      shopify_instructions: 'In your Shopify admin, go to Online Store → Themes → Actions → Edit Code → theme.liquid and paste before </head>.',
    });
  } catch (err) { next(err); }
});

module.exports = router;
