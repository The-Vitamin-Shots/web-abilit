const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const outDir = path.join(__dirname, 'dist');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

// Inline the CSS into the JS
const cssPath = path.join(__dirname, 'src', 'widget.css');
const css = fs.readFileSync(cssPath, 'utf8');

const banner = `/*! WebAccess Widget v1.0.0 — https://webaccess.io */`;

esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'src', 'widget.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2018'],
  outfile: path.join(outDir, 'widget.js'),
  define: {
    '__INLINE_CSS__': JSON.stringify(css),
  },
  banner: { js: banner },
});

// Also output unminified CSS separately for cache
fs.writeFileSync(path.join(outDir, 'widget.css'), css);

const stats = fs.statSync(path.join(outDir, 'widget.js'));
console.log(`✓ Widget built: ${(stats.size / 1024).toFixed(1)} KB`);
