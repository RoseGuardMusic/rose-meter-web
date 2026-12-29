// Serves this folder on http://localhost:5178 for testing (this computer only). --songs <folder> adds it as /songs/.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), i = process.argv.indexOf('--songs');
const songs = i > 0 ? path.resolve(process.argv[i + 1]) : null;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' };
createServer(async (q, s) => {
  let p = decodeURIComponent(new URL(q.url, 'http://x').pathname), base = root;
  if (songs && p.startsWith('/songs/')) { base = songs; p = p.slice(6); }
  const f = path.resolve(base, '.' + (p.endsWith('/') ? p + 'index.html' : p));
  try {
    if (f !== base && !f.startsWith(base + path.sep)) throw 0;
    const data = await readFile(f);
    s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
  } catch { s.writeHead(404).end('Not found'); }
}).listen(5178, '127.0.0.1', () => console.log('http://localhost:5178'));
