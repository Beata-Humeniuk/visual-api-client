import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchResponse, readResponse } from '../src/response';
import { fixture, op } from './helpers';

const read = (m: any, o: any, status: number, type: string, text: string) => readResponse(o, m.defs, status, type, text, Buffer.from(text));

test('matches documented responses and parses JSON', async () => {
  const m = await fixture('orders.openapi.yaml');
  const o = op(m, 'getOrder');
  assert.equal(matchResponse(o, 404)?.description, 'No such order');
  const r = read(m, o, 200, 'application/json', '{"status":"PAID"}');
  assert.equal(r.format, 'json');
  assert.deepEqual(r.value, { status: 'PAID' });
  assert.equal(r.schema?.ref, 'Order');
  assert.equal(r.statusDescription, 'The order');
  assert.equal(read(m, o, 200, 'application/json', '{bad').parseError?.startsWith('The body is not valid JSON'), true);
  assert.equal(read(m, o, 204, '', '').format, 'empty');
});

test('SOAP response: typed values, arrays, attributes and text content', async () => {
  const m = await fixture('invoices.wsdl');
  const xml = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>
    <i:GetInvoiceResponse xmlns:i="urn:example:invoices" version="2"><i:invoiceId>42</i:invoiceId><i:currency>PLN</i:currency>
    <i:line><i:description>A</i:description><i:amount currency="EUR">1.5</i:amount></i:line></i:GetInvoiceResponse></s:Body></s:Envelope>`;
  const r = read(m, m.operations[0], 200, 'text/xml', xml);
  assert.deepEqual(r.value, {
    GetInvoiceResponse: { invoiceId: 42, currency: 'PLN', line: [{ description: 'A', amount: { _value: 1.5, currency: 'EUR' } }], version: '2' }
  });
});

test('SOAP 1.1 and 1.2 faults', async () => {
  const m = await fixture('invoices.wsdl');
  const f11 = read(m, m.operations[0], 500, 'text/xml', '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>Bad id</faultstring><detail><code>17</code></detail></s:Fault></s:Body></s:Envelope>');
  assert.deepEqual(f11.fault, { code: 's:Client', message: 'Bad id', detail: { code: '17' } });
  const f12 = read(m, m.operations[1], 500, 'application/soap+xml', '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"><e:Body><e:Fault><e:Code><e:Value>e:Sender</e:Value></e:Code><e:Reason><e:Text xml:lang="en">No</e:Text></e:Reason></e:Fault></e:Body></e:Envelope>');
  assert.equal(f12.fault?.code, 'e:Sender');
  assert.equal(f12.fault?.message, 'No');
});

test('binary bodies are summarised', () => {
  const r = readResponse(undefined, {}, 200, 'image/png', '', Buffer.from([0x89, 0x50, 0, 1]));
  assert.equal(r.format, 'binary');
});
