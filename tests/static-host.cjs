// Deliberately plain static host: no COOP/COEP, no caching headers.
// If WASM threads work here it is because the service worker made them work.
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', 'dist');
const ASSETS = path.join(__dirname, '..', 'test-assets');
const MIME = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript',
  '.css':'text/css', '.json':'application/json', '.webmanifest':'application/manifest+json',
  '.wasm':'application/wasm', '.data':'application/octet-stream', '.png':'image/png',
  '.svg':'image/svg+xml', '.wav':'audio/wav', '.pdf':'application/pdf', '.epub':'application/epub+zip' };
http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  let file;
  if (p.startsWith('/dev-models/')) file = path.join(ASSETS, path.basename(p));
  else { if (p === '/' || !path.extname(p)) p = '/index.html'; file = path.join(ROOT, p); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('nope'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
                       'Content-Length': fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
}).listen(4190, () => console.log('static host on http://localhost:4190'));
