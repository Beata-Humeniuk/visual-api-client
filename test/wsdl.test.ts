import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveSchema } from '../src/model';
import { fixture } from './helpers';

test('reads SOAP 1.1 and 1.2 ports with actions and endpoints', async () => {
  const m = await fixture('invoices.wsdl');
  assert.equal(m.kind, 'wsdl');
  assert.equal(m.operations.length, 2);
  const [soap11, soap12] = m.operations;
  assert.equal(soap11.soap!.version, '1.1');
  assert.equal(soap12.soap!.version, '1.2');
  assert.equal(soap11.soap!.action, 'urn:example:invoices/GetInvoice');
  assert.deepEqual(soap11.servers, ['https://soap.example.test/invoices']);
  assert.equal(soap11.description, 'Reads one invoice.');
  assert.deepEqual(m.warnings, []);
});

test('XSD documentation becomes labels, minOccurs/maxOccurs become required/arrays', async () => {
  const m = await fixture('invoices.wsdl');
  const input = m.operations[0].soap!.input!.properties![0];
  assert.equal(input.xml?.ns, 'urn:example:invoices');
  const [invoiceId, includeLines] = input.properties!;
  assert.equal(invoiceId.description, 'Invoice number');
  assert.equal(invoiceId.type, 'integer');
  assert.equal(invoiceId.required, true);
  assert.equal(includeLines.required, undefined);
  const out = m.operations[0].soap!.output!.properties![0];
  const line = out.properties!.find(p => p.name === 'line')!;
  assert.equal(line.type, 'array');
  assert.equal(out.properties!.find(p => p.name === 'version')!.xml?.attribute, true);
});

test('imported schema: enumerations with documentation and simpleContent with attributes', async () => {
  const m = await fixture('invoices.wsdl');
  const out = m.operations[0].soap!.output!.properties![0];
  const currency = out.properties!.find(p => p.name === 'currency')!;
  assert.deepEqual(currency.enum, ['PLN', 'EUR']);
  assert.equal(currency.enumDescriptions?.PLN, 'Polish zloty');
  const line = resolveSchema(out.properties!.find(p => p.name === 'line')!.items!, m.defs);
  const amount = resolveSchema(line.properties!.find(p => p.name === 'amount')!, m.defs);
  assert.equal(amount.properties![0].xml?.text, true);
  assert.equal(amount.properties![1].name, 'currency');
  assert.equal(amount.properties![1].xml?.attribute, true);
});
