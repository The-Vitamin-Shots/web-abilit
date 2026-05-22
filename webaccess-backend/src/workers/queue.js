const { Queue, Worker } = require('bullmq');
const Redis = require('ioredis');
const { runScan } = require('../services/scanner');

let scanQueue = null;
let inlineMode = false;
const inlinePending = [];
let processingInline = false;

function getConnection() {
  if (!process.env.REDIS_URL) return null;
  return new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
}

function init() {
  if (scanQueue || inlineMode) return;
  const conn = getConnection();
  if (!conn) {
    inlineMode = true;
    console.log('[Queue] No REDIS_URL — using inline scan processor');
    return;
  }
  try {
    scanQueue = new Queue('scans', { connection: conn });
    new Worker('scans', async (job) => {
      console.log(`[Worker] Processing scan ${job.data.scanId}`);
      await runScan(job.data.scanId);
    }, { connection: getConnection(), concurrency: 2 });
    console.log('[Queue] BullMQ scan worker initialized');
  } catch (e) {
    console.error('[Queue] Failed to init BullMQ, falling back to inline:', e.message);
    inlineMode = true;
  }
}

async function processInline() {
  if (processingInline) return;
  processingInline = true;
  while (inlinePending.length > 0) {
    const id = inlinePending.shift();
    try {
      await runScan(id);
    } catch (e) {
      console.error('Inline scan error:', e);
    }
  }
  processingInline = false;
}

async function enqueueScan(scanId) {
  init();
  if (scanQueue) {
    await scanQueue.add('scan', { scanId }, { 
      removeOnComplete: 1000, 
      removeOnFail: 1000,
      attempts: 1,
    });
  } else {
    inlinePending.push(scanId);
    setImmediate(processInline);
  }
}

module.exports = { enqueueScan, init };
