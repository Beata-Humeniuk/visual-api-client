import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';

const ROOT = path.join(__dirname, '..', '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('webview inserts untrusted text only as text, never as HTML', () => {
  const script = read('media/webview.js');
  const innerHtml = [...script.matchAll(/\.innerHTML\s*=\s*([^;]+);/g)].map(m => m[1].trim());
  assert.deepEqual(innerHtml, ['TRASH_SVG']);
  assert.ok(/const TRASH_SVG = '<svg[^']*';/.test(script));
  for (const pattern of [/outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function/, /setAttribute\(\s*['"]on/]) {
    assert.ok(!pattern.test(script), pattern.toString());
  }
});

test('webview Content Security Policy blocks network access and inline code', () => {
  const host = read('src/extension.ts');
  assert.match(host, /`default-src 'none'`/);
  assert.match(host, /`connect-src 'none'`/);
  assert.match(host, /`script-src 'nonce-\$\{nonce\}'`/);
  assert.match(host, /localResourceRoots: \[\]/);
  assert.ok(!/unsafe-inline|unsafe-eval/.test(host));
  assert.ok(!/\son[a-z]+=/i.test(read('media/webview.html')));
});

test('untrusted workspaces cannot turn off TLS certificate verification', () => {
  const manifest = JSON.parse(read('package.json'));
  const untrusted = manifest.capabilities.untrustedWorkspaces;
  assert.equal(untrusted.supported, 'limited');
  assert.deepEqual(untrusted.restrictedConfigurations, ['visualApiClient.allowInsecureTls']);
  assert.ok('visualApiClient.allowInsecureTls' in manifest.contributes.configuration.properties);
});
