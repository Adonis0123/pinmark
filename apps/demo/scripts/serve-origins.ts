// Two foreign origins for the demo. 4331 serves images without `Access-Control-Allow-Origin`,
// 4332 serves the page inside the cross-origin iframe. Stop both with Ctrl+C or SIGTERM.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename } from 'node:path';

const images = new URL('../public/images/', import.meta.url);

const EMBED = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>跨域内容</title>
<style>body{margin:0;font:14px/1.6 system-ui;color:#1c2b22;background:#e9f3ec;display:grid;place-content:center;height:100vh;text-align:center}
strong{font-size:18px}button{margin-top:10px;font:inherit;border:0;border-radius:8px;padding:6px 14px;background:#1f6b45;color:#fff}</style>
<div><strong>第三方预约表单</strong><br>这块内容来自另一个源<br><button type="button">预约到店</button></div></html>`;

const external = createServer((req, res) => {
  const name = basename(new URL(req.url ?? '/', 'http://localhost').pathname);
  readFile(new URL(name, images)).then(
    (body) => res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(body),
    () => res.writeHead(404).end(),
  );
});

const embed = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(EMBED);
});

external.listen(4331, 'localhost', () => console.log(`images without CORS on 4331, pid ${process.pid}`));
embed.listen(4332, 'localhost', () => console.log(`iframe origin on 4332, pid ${process.pid}`));
