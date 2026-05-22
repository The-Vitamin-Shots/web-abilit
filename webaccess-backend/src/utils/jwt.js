const jwt = require('jsonwebtoken');

const SECRET = process.env.JWT_SECRET || 'dev-secret';
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'dev-refresh-secret';

function signAccess(userId) {
  return jwt.sign({ userId, type: 'access' }, SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '15m' });
}

function signRefresh(userId) {
  return jwt.sign({ userId, type: 'refresh' }, REFRESH_SECRET, { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d' });
}

function verifyRefresh(token) {
  return jwt.verify(token, REFRESH_SECRET);
}

function issueTokens(userId) {
  return {
    accessToken: signAccess(userId),
    refreshToken: signRefresh(userId),
  };
}

module.exports = { signAccess, signRefresh, verifyRefresh, issueTokens };
