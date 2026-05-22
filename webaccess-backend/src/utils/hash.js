const bcrypt = require('bcryptjs');
const crypto = require('crypto');

async function hashPassword(plain) {
  return bcrypt.hash(plain, 12);
}

async function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function hashIp(ip) {
  return crypto.createHash('sha256').update((ip || '') + (process.env.JWT_SECRET || '')).digest('hex').slice(0, 32);
}

function generateSiteKey() {
  return 'wa_' + crypto.randomBytes(20).toString('hex');
}

function generateApiKey() {
  const prefix = 'wak_live_';
  const random = crypto.randomBytes(24).toString('base64url');
  const full = prefix + random;
  const hash = crypto.createHash('sha256').update(full).digest('hex');
  return { full, prefix: full.slice(0, 16), hash };
}

function slugify(text) {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'org';
}

module.exports = { hashPassword, verifyPassword, randomToken, hashIp, generateSiteKey, generateApiKey, slugify };
