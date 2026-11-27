import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRequest, flattenForm, toCurl } from '../src/request';
import { fixture, noFiles, op } from './helpers';

test('REST: path, query arrays, header params, bearer token and JSON body', async () => {
  const m = await fixture('orders.openapi.yaml');
  const get = await buildRequest({
    operation: op(m, 'getOrder'), defs: m.defs, baseUrl: m.servers[0],
    values: { path: { orderId: 'a/b' }, query: { expand: ['customer', 'lines'] }, header: { 'X-Trace': 't1' } },
    auth: { type: 'bearer', token: 'tok' }, headers: [['X-Extra', '1']]
  }, noFiles);
  assert.equal(get.url, 'https://api.example.test/v1/orders/a%2Fb?expand=customer&expand=lines');
  assert.deepEqual(get.headers.find(h => h[0] === 'Authorization'), ['Authorization', 'Bearer tok']);
  assert.ok(get.headers.some(h => h[0] === 'X-Trace' && h[1] === 't1'));
  assert.ok(get.headers.some(h => h[0] === 'X-Extra'));
  assert.equal(get.body, undefined);

  const post = await buildRequest({
    operation: op(m, 'createOrder'), defs: m.defs, baseUrl: m.servers[0],
    values: { body: { status: 'NEW', lines: [{ sku: 'A', quantity: 2 }] } }, auth: { type: 'none' }, headers: []
  }, noFiles);
  assert.deepEqual(JSON.parse(post.body as string), { status: 'NEW', lines: [{ sku: 'A', quantity: 2 }] });
  assert.ok(post.headers.some(h => h[0] === 'Content-Type' && h[1] === 'application/json'));
  assert.match(toCurl(post), /^curl -X POST 'https:\/\/api.example.test\/v1\/orders'/);
});

test('REST: XML body follows schema names; user headers override generated ones', async () => {
  const m = await fixture('orders.openapi.yaml');
  const built = await buildRequest({
    operation: op(m, 'createOrder'), defs: m.defs, baseUrl: 'http://x', contentType: 'application/xml',
    values: { body: { status: 'PAID', lines: [{ sku: 'A' }, { sku: 'B' }] } },
    auth: { type: 'basic', username: 'u', password: 'p' }, headers: [['Authorization', 'Custom 1']]
  }, noFiles);
  assert.match(built.body as string, /<order>\s*<status>PAID<\/status>\s*<lines>\s*<sku>A<\/sku>\s*<\/lines>\s*<lines>/);
  assert.deepEqual(built.headers.filter(h => h[0] === 'Authorization'), [['Authorization', 'Custom 1']]);
});

test('REST: API key in the query string, multipart with a file', async () => {
  const m = await fixture('pets.swagger.json');
  const list = await buildRequest({
    operation: op(m, 'listPets'), defs: m.defs, baseUrl: m.servers[0], values: { query: { limit: 5 } },
    auth: { type: 'apiKey', apiKeyName: 'key', apiKeyIn: 'query', apiKeyValue: 's 1' }, headers: []
  }, noFiles);
  assert.equal(list.url, 'https://pets.example.test/api/pets?limit=5&key=s%201');
  const upload = await buildRequest({
    operation: op(m, 'uploadPhoto'), defs: m.defs, baseUrl: m.servers[0],
    values: { path: { id: 3 }, body: { caption: 'hi', file: { $file: '/tmp/x.png', name: 'x.png' } } },
    auth: { type: 'none' }, headers: []
  }, async () => Buffer.from('PNGDATA'));
  const text = (upload.body as Buffer).toString('utf8');
  assert.match(text, /name="caption"\r\n\r\nhi\r\n/);
  assert.match(text, /filename="x.png"\r\nContent-Type: application\/octet-stream\r\n\r\nPNGDATA/);
  assert.match(upload.headers.find(h => h[0] === 'Content-Type')![1], /^multipart\/form-data; boundary=/);
});

test('flattenForm uses bracket keys and repeats arrays', () => {
  assert.deepEqual(flattenForm({ a: 1, b: { c: 'x' }, d: [1, 2] }), [['a', '1'], ['b[c]', 'x'], ['d', '1'], ['d', '2']]);
});

test('SOAP 1.1: envelope, SOAPAction and SAML in WS-Security', async () => {
  const m = await fixture('invoices.wsdl');
  const built = await buildRequest({
    operation: m.operations[0], defs: m.defs, baseUrl: 'https://soap.example.test/invoices',
    values: { body: { GetInvoice: { invoiceId: 7 } } },
    auth: { type: 'saml', saml: { assertion: '<?xml version="1.0"?>\n<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="a"/>', placement: 'wsse' } },
    headers: []
  }, noFiles);
  const body = built.body as string;
  assert.equal(built.url, 'https://soap.example.test/invoices');
  assert.ok(built.headers.some(h => h[0] === 'SOAPAction' && h[1] === '"urn:example:invoices/GetInvoice"'));
  assert.ok(built.headers.some(h => h[0] === 'Content-Type' && h[1].startsWith('text/xml')));
  assert.match(body, /<soapenv:Header>\s*<wsse:Security xmlns:wsse="[^"]+" soapenv:mustUnderstand="1"><saml:Assertion [^>]*\/><\/wsse:Security>/);
  assert.match(body, /<ns1:GetInvoice xmlns:ns1="urn:example:invoices">\s*<ns1:invoiceId>7<\/ns1:invoiceId>\s*<\/ns1:GetInvoice>/);
});

test('SOAP 1.2: action in Content-Type; SAML in the Authorization header; empty body still has the wrapper', async () => {
  const m = await fixture('invoices.wsdl');
  const built = await buildRequest({
    operation: m.operations[1], defs: m.defs, baseUrl: 'http://x', values: {},
    auth: { type: 'saml', saml: { assertion: '<a>x</a>', placement: 'authorization', scheme: 'SAML', encoding: 'base64' } },
    headers: []
  }, noFiles);
  assert.ok(built.headers.some(h => h[0] === 'Content-Type' && h[1] === 'application/soap+xml; charset=utf-8; action="urn:example:invoices/GetInvoice"'));
  assert.ok(!built.headers.some(h => h[0] === 'SOAPAction'));
  assert.deepEqual(built.headers.find(h => h[0] === 'Authorization'), ['Authorization', 'SAML ' + Buffer.from('<a>x</a>').toString('base64')]);
  assert.match(built.body as string, /<ns1:GetInvoice xmlns:ns1="urn:example:invoices"\/>/);
});

test('SOAP: UsernameToken and malformed SAML', async () => {
  const m = await fixture('invoices.wsdl');
  const built = await buildRequest({
    operation: m.operations[0], defs: m.defs, baseUrl: 'http://x', values: {},
    auth: { type: 'wsseUsername', username: 'u', password: 'p<' }, headers: []
  }, noFiles);
  assert.match(built.body as string, /<wsse:Username>u<\/wsse:Username>\s*<wsse:Password Type="[^"]+#PasswordText">p&lt;<\/wsse:Password>/);
  await assert.rejects(buildRequest({
    operation: m.operations[0], defs: m.defs, baseUrl: 'http://x', values: {},
    auth: { type: 'saml', saml: { assertion: '<a>', placement: 'wsse' } }, headers: []
  }, noFiles), /Missing end tag/);
});
