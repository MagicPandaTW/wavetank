/**
 * serve.js
 * 一個不依賴任何套件的最小靜態檔案伺服器。
 *
 * 為什麼需要這個：debug-runner/DebugRunner.js 是用 <script type="module">
 * 載入的 ES module，瀏覽器（尤其是 Chrome）不允許直接用 file:// 開啟
 * 本機檔案來載入 module（會出現 CORS 錯誤），必須透過 http:// 伺服。
 *
 * 使用方式：
 *   node serve.js
 *   然後瀏覽器開啟 http://localhost:8080/debug-runner/
 *
 * 可用環境變數 PORT 指定其他埠號，例如：
 *   PORT=3000 node serve.js
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8080;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath.endsWith('/')) urlPath += 'index.html';

  const filePath = path.join(__dirname, urlPath);

  // 避免路徑跳脫到專案目錄之外
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`404 Not Found: ${urlPath}`);
      return;
    }
    const ext = path.extname(filePath);
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[錯誤] Port ${PORT} 已經被佔用。`);
    console.error(`可能原因：`);
    console.error(`  1. 已經有一個 serve.js 在跑了——直接開瀏覽器連到`);
    console.error(`     http://localhost:${PORT}/three-demo/ 看看是不是已經可以用，`);
    console.error(`     不需要再啟動一次。`);
    console.error(`  2. 有其他程式佔用了這個 port——可以用另一個 port 啟動：`);
    console.error(`     PORT=3000 node serve.js`);
    console.error(`     然後改連 http://localhost:3000/three-demo/`);
  } else {
    console.error('[錯誤] 伺服器啟動失敗：', err.message);
  }
  process.exitCode = 1;
});

server.listen(PORT, () => {
  console.log(`水波槽模擬器已啟動：http://localhost:${PORT}/`);
});
