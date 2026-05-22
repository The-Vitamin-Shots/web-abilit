const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const { query } = require('../db/pool');

// Load axe-core source once
let axeSource = null;
function getAxeSource() {
  if (axeSource) return axeSource;
  try {
    axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  } catch (e) {
    console.error('Could not load axe-core:', e.message);
    axeSource = '';
  }
  return axeSource;
}

let browserPromise = null;
async function getBrowser() {
  if (browserPromise) return browserPromise;
  browserPromise = puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-web-security',
      '--no-zygote',
      '--single-process',
    ],
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH || undefined,
  }).catch(err => {
    console.error('Puppeteer launch failed:', err.message);
    browserPromise = null;
    throw err;
  });
  return browserPromise;
}

// Discover URLs from a page (simple same-origin link discovery)
async function discoverUrls(page, baseUrl, maxLinks = 20) {
  try {
    const links = await page.evaluate((base) => {
      const origin = new URL(base).origin;
      const anchors = Array.from(document.querySelectorAll('a[href]'));
      const urls = new Set();
      for (const a of anchors) {
        try {
          const u = new URL(a.href, base);
          if (u.origin === origin && !u.hash) {
            const clean = u.origin + u.pathname;
            if (!clean.match(/\.(jpg|png|pdf|zip|mp4|mp3|svg|ico|css|js)$/i)) {
              urls.add(clean);
            }
          }
        } catch (e) {}
      }
      return Array.from(urls);
    }, baseUrl);
    return links.slice(0, maxLinks);
  } catch (e) {
    return [];
  }
}

async function runAxeOnPage(page, wcagLevel = 'AA') {
  await page.evaluate(getAxeSource());
  const tags = ['wcag2a', 'wcag21a', 'wcag22a'];
  if (wcagLevel === 'AA' || wcagLevel === 'AAA') {
    tags.push('wcag2aa', 'wcag21aa', 'wcag22aa');
  }
  if (wcagLevel === 'AAA') {
    tags.push('wcag2aaa', 'wcag21aaa');
  }

  const results = await page.evaluate(async (runTags) => {
    try {
      const r = await window.axe.run(document, {
        runOnly: { type: 'tag', values: runTags },
        resultTypes: ['violations'],
      });
      return { ok: true, violations: r.violations };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }, tags);
  return results;
}

// Main scan execution
async function runScan(scanId) {
  console.log(`[Scanner] Starting scan ${scanId}`);
  await query("UPDATE scans SET status = 'running', started_at = NOW() WHERE id = $1", [scanId]);

  const scanRow = (await query(`
    SELECT s.*, st.url as site_url, st.id as site_id 
    FROM scans s 
    JOIN sites st ON st.id = s.site_id 
    WHERE s.id = $1
  `, [scanId])).rows[0];

  if (!scanRow) throw new Error('Scan not found');

  let browser;
  try {
    browser = await getBrowser();
  } catch (e) {
    await query("UPDATE scans SET status = 'failed', error_message = $1, completed_at = NOW() WHERE id = $2",
      [`Browser unavailable: ${e.message}`, scanId]);
    return;
  }

  const maxPages = Math.min(scanRow.max_pages || 5, 50);
  const wcagLevel = scanRow.wcag_level || 'AA';
  const visited = new Set();
  const queue = [scanRow.site_url];
  let pagesScanned = 0;
  let totalViolations = 0;
  const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };

  try {
    while (queue.length > 0 && pagesScanned < maxPages) {
      const url = queue.shift();
      if (visited.has(url)) continue;
      visited.add(url);

      const page = await browser.newPage();
      try {
        await page.setUserAgent('Mozilla/5.0 (compatible; WebAccessBot/1.0)');
        await page.setViewport({ width: 1280, height: 800 });
        const resp = await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
        const statusCode = resp ? resp.status() : 0;
        const title = await page.title().catch(() => '');

        const pageRow = await query(
          'INSERT INTO scan_pages (scan_id, url, title, status_code) VALUES ($1, $2, $3, $4) RETURNING id',
          [scanId, url, title, statusCode]
        );

        if (statusCode >= 200 && statusCode < 400) {
          const axeResult = await runAxeOnPage(page, wcagLevel);
          if (axeResult.ok && Array.isArray(axeResult.violations)) {
            let pageViolations = 0;
            for (const v of axeResult.violations) {
              for (const node of v.nodes || []) {
                counts[v.impact] = (counts[v.impact] || 0) + 1;
                totalViolations++;
                pageViolations++;
                await query(`
                  INSERT INTO violations 
                    (scan_id, scan_page_id, site_id, rule_id, impact, description, help, help_url, wcag_tags, element_html, element_selector, page_url, failure_summary)
                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                `, [
                  scanId,
                  pageRow.rows[0].id,
                  scanRow.site_id,
                  v.id,
                  v.impact || 'moderate',
                  v.description || '',
                  v.help || '',
                  v.helpUrl || '',
                  v.tags || [],
                  (node.html || '').slice(0, 2000),
                  (node.target || []).join(' '),
                  url,
                  (node.failureSummary || '').slice(0, 2000),
                ]);
              }
            }
            await query('UPDATE scan_pages SET violations_count = $1 WHERE id = $2', [pageViolations, pageRow.rows[0].id]);
          }

          // Discover more URLs on first page
          if (pagesScanned === 0 && maxPages > 1) {
            const more = await discoverUrls(page, url, maxPages * 2);
            for (const u of more) if (!visited.has(u)) queue.push(u);
          }
        }

        pagesScanned++;
      } catch (pageErr) {
        console.error(`[Scanner] Page error ${url}:`, pageErr.message);
      } finally {
        await page.close().catch(() => {});
      }
    }

    const score = computeScore(counts, pagesScanned);

    await query(`
      UPDATE scans SET 
        status = 'completed',
        pages_scanned = $1,
        total_violations = $2,
        critical_count = $3,
        serious_count = $4,
        moderate_count = $5,
        minor_count = $6,
        compliance_score = $7,
        completed_at = NOW()
      WHERE id = $8
    `, [pagesScanned, totalViolations, counts.critical, counts.serious, counts.moderate, counts.minor, score, scanId]);

    await query(`
      UPDATE sites SET 
        last_scan_at = NOW(),
        compliance_score = $1,
        total_violations = $2
      WHERE id = $3
    `, [score, totalViolations, scanRow.site_id]);

    console.log(`[Scanner] Completed scan ${scanId}: ${pagesScanned} pages, ${totalViolations} violations, score ${score}`);
  } catch (err) {
    console.error(`[Scanner] Scan ${scanId} failed:`, err);
    await query("UPDATE scans SET status = 'failed', error_message = $1, completed_at = NOW() WHERE id = $2",
      [err.message, scanId]);
  }
}

function computeScore(counts, pagesScanned) {
  if (pagesScanned === 0) return 0;
  const penalty = counts.critical * 10 + counts.serious * 5 + counts.moderate * 2 + counts.minor * 1;
  const perPage = penalty / pagesScanned;
  const score = Math.max(0, Math.min(100, Math.round(100 - perPage)));
  return score;
}

// Quick single-URL scan (no DB writes, for public tool)
async function quickScan(url, wcagLevel = 'AA') {
  let browser;
  try {
    browser = await getBrowser();
  } catch (e) {
    return { ok: false, error: 'Scanner temporarily unavailable' };
  }

  const page = await browser.newPage();
  try {
    await page.setUserAgent('Mozilla/5.0 (compatible; WebAccessBot/1.0)');
    await page.setViewport({ width: 1280, height: 800 });
    const resp = await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    const statusCode = resp ? resp.status() : 0;
    if (statusCode < 200 || statusCode >= 400) {
      return { ok: false, error: `Site returned ${statusCode}` };
    }
    const result = await runAxeOnPage(page, wcagLevel);
    if (!result.ok) return { ok: false, error: result.error };
    
    const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    let total = 0;
    const violations = [];
    for (const v of result.violations) {
      for (const node of v.nodes || []) {
        counts[v.impact] = (counts[v.impact] || 0) + 1;
        total++;
        if (violations.length < 50) {
          violations.push({
            ruleId: v.id,
            impact: v.impact,
            description: v.description,
            help: v.help,
            helpUrl: v.helpUrl,
            wcagTags: (v.tags || []).filter(t => t.startsWith('wcag')),
            element: (node.html || '').slice(0, 500),
            selector: (node.target || []).join(' '),
          });
        }
      }
    }
    const score = computeScore(counts, 1);
    return { ok: true, score, total, counts, violations, pageTitle: await page.title().catch(() => '') };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    await page.close().catch(() => {});
  }
}

async function closeBrowser() {
  if (browserPromise) {
    const b = await browserPromise;
    await b.close().catch(() => {});
    browserPromise = null;
  }
}

module.exports = { runScan, quickScan, closeBrowser };
