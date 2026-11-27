import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import { sendHttp } from '../src/http';

function serve(handler: http.RequestListener): Promise<{ url: string; close: () => void }> {
  return new Promise(resolve => {
    const server = http.createServer(handler).listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      resolve({ url: 'http://127.0.0.1:' + port, close: () => server.close() });
    });
  });
}

test('follows redirects without leaking credentials across origins, and decompresses gzip', async () => {
  const other = await serve((req, res) => {
    res.end(JSON.stringify({ auth: req.headers.authorization ?? null }));
  });
  const main = await serve((req, res) => {
    if (req.url === '/away') {
      res.writeHead(302, { Location: other.url + '/x' });
      res.end();
    } else {
      res.writeHead(200, { 'Content-Encoding': 'gzip' });
      res.end(zlib.gzipSync('hello'));
    }
  });
  try {
    const gz = await sendHttp({ method: 'GET', url: main.url + '/gz', headers: [] });
    assert.equal(gz.body.toString(), 'hello');
    const redirected = await sendHttp({ method: 'GET', url: main.url + '/away', headers: [['Authorization', 'Bearer x']], followRedirects: true });
    assert.equal(redirected.status, 200);
    assert.deepEqual(JSON.parse(redirected.body.toString()), { auth: null });
  } finally {
    main.close();
    other.close();
  }
});

test('rejects non-http URLs and can be cancelled', async () => {
  await assert.rejects(sendHttp({ method: 'GET', url: 'file:///etc/passwd', headers: [] }), /Only http and https/);
  const slow = await serve(() => { /* never answers */ });
  try {
    const controller = new AbortController();
    const pending = sendHttp({ method: 'GET', url: slow.url, headers: [], signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, /cancelled|abort/i);
  } finally {
    slow.close();
  }
});
