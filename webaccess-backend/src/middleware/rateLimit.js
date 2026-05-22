const rateLimit = require('express-rate-limit');

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many auth attempts, please try later' },
  standardHeaders: true,
  legacyHeaders: false,
});

const toolLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: { error: 'Free tool rate limit reached. Please sign up.' },
  standardHeaders: true,
});

const scanLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  message: { error: 'Scan rate limit reached, slow down' },
});

const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
});

module.exports = { authLimiter, toolLimiter, scanLimiter, generalLimiter };
