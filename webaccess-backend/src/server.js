require('dotenv').config();
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const fs = require('fs');

const errorHandler = require('./middleware/errorHandler');

const app = express();

// Trust Railway/proxy headers
app.set('trust proxy', 1);

// CORS - permissive for widget endpoint, restricted for API
app.use((req, res, next) => {
  const origin = req.headers.origin || '*';
  // Widget endpoints need to be accessible from any origin
  if (req.path.startsWith('/widget') || req.path.startsWith('/api/public') || req.path.startsWith('/v1/widget')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Site-Key');
  } else {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Site-Key, Stripe-Signature');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Stripe webhook needs raw body — register BEFORE json parser
app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), require('./routes/billing').webhookHandler);

app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('tiny'));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString(), version: '1.0.0' });
});

// Serve widget bundle
app.get('/widget.js', (req, res) => {
  const widgetPath = path.join(__dirname, '..', 'widget', 'dist', 'widget.js');
  if (fs.existsSync(widgetPath)) {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(widgetPath);
  } else {
    res.status(404).send('// Widget bundle not built. Run: node widget/build.js');
  }
});

app.get('/widget.css', (req, res) => {
  const cssPath = path.join(__dirname, '..', 'widget', 'dist', 'widget.css');
  if (fs.existsSync(cssPath)) {
    res.setHeader('Content-Type', 'text/css; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(cssPath);
  } else {
    res.status(404).send('/* not built */');
  }
});

// API routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/sites', require('./routes/sites'));
app.use('/api/scans', require('./routes/scans'));
app.use('/api/widget', require('./routes/widget'));
app.use('/api/ai', require('./routes/ai'));
app.use('/api/billing', require('./routes/billing').router);
app.use('/api/statements', require('./routes/statements'));
app.use('/api/team', require('./routes/team'));
app.use('/api/tools', require('./routes/tools'));
app.use('/api/admin', require('./routes/admin'));

// Public widget config endpoint (no auth)
app.use('/v1/widget', require('./routes/publicWidget'));

// 404
app.use((req, res) => {
  res.status(404).json({ error: 'Not found', path: req.path });
});

// Errors
app.use(errorHandler);

const PORT = process.env.PORT || 3000;

const server = app.listen(PORT, () => {
  console.log(`WebAccess API running on port ${PORT}`);
  console.log(`Health: http://localhost:${PORT}/api/health`);
  console.log(`Widget: http://localhost:${PORT}/widget.js`);
});

// Optional: spin up scan worker in same process if no Redis
if (!process.env.REDIS_URL) {
  console.log('No REDIS_URL — running inline scan processor');
  require('./workers/inlineScanner');
}

process.on('SIGTERM', () => {
  console.log('SIGTERM received, closing...');
  server.close(() => process.exit(0));
});

module.exports = app;
