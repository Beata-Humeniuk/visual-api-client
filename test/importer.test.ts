import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { importValues } from '../src/importer';
import { fixture, op } from './helpers';

test('JSON body, parameters by name, and saved forms', async () => {
  const m = await fixture('orders.openapi.yaml');
  assert.deepEqual(importValues('{"status":"NEW"}', op(m, 'createOrder'), m.defs), { body: { status: 'NEW' } });
  assert.deepEqual(importValues('{"orderId":"9","expand":["lines"],"other":1}', op(m, 'getOrder'), m.defs), { path: { orderId: '9' }, query: { expand: ['lines'] } });
  const saved = importValues('{"path":{"orderId":"1"},"header":{"X-Trace":"t"}}', op(m, 'getOrder'), m.defs);
  assert.deepEqual(saved.path, { orderId: '1' });
  assert.deepEqual(saved.header, { 'X-Trace': 't' });
});

test('XML body for an OpenAPI operation uses the schema for arrays and types', async () => {
  const m = await fixture('orders.openapi.yaml');
  const v = importValues('<order><status>PAID</status><priority>2</priority><lines><sku>A</sku><quantity>3</quantity></lines></order>', op(m, 'createOrder'), m.defs);
  assert.deepEqual(v.body, { status: 'PAID', priority: 2, lines: [{ sku: 'A', quantity: 3 }] });
});

test('SOAP: whole envelope, bare element and JSON content', async () => {
  const m = await fixture('invoices.wsdl');
  const o = m.operations[0];
  const envelope = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><GetInvoice xmlns="urn:example:invoices"><invoiceId>5</invoiceId><includeLines>true</includeLines></GetInvoice></s:Body></s:Envelope>';
  assert.deepEqual(importValues(envelope, o, m.defs).body, { GetInvoice: { invoiceId: 5, includeLines: true } });
  assert.deepEqual(importValues('<GetInvoice xmlns="urn:example:invoices"><invoiceId>6</invoiceId></GetInvoice>', o, m.defs).body, { GetInvoice: { invoiceId: 6 } });
  assert.deepEqual(importValues('{"invoiceId": 8}', o, m.defs).body, { GetInvoice: { invoiceId: 8 } });
  assert.throws(() => importValues('nope', o, m.defs), /neither valid JSON nor XML/);
});
