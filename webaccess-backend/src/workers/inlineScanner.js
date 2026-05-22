const { query } = require('../db/pool');
const { runScan } = require('../services/scanner');

let running = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    // Check for stuck scans (queued > 30s)
    const queued = await query(`SELECT id FROM scans WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`);
    if (queued.rows[0]) {
      await runScan(queued.rows[0].id);
    }

    // Check scheduled scans
    const scheduled = await query(`
      SELECT ss.*, s.id as site_id FROM scheduled_scans ss
      JOIN sites s ON s.id = ss.site_id
      WHERE ss.enabled = TRUE AND ss.next_run_at <= NOW() AND s.active = TRUE
      LIMIT 1
    `);
    if (scheduled.rows[0]) {
      const ss = scheduled.rows[0];
      const newScan = await query(`
        INSERT INTO scans (site_id, max_pages, wcag_level, scan_type) 
        VALUES ($1, 10, 'AA', 'scheduled') RETURNING id
      `, [ss.site_id]);
      const nextInterval = ss.frequency === 'daily' ? '1 day' : ss.frequency === 'weekly' ? '7 days' : '30 days';
      await query(`UPDATE scheduled_scans SET last_run_at = NOW(), next_run_at = NOW() + INTERVAL '${nextInterval}' WHERE id = $1`, [ss.id]);
      await runScan(newScan.rows[0].id);
    }
  } catch (e) {
    console.error('[InlineScanner] tick error:', e.message);
  }
  running = false;
}

// Tick every 15 seconds
setInterval(tick, 15000);
console.log('[InlineScanner] running');
