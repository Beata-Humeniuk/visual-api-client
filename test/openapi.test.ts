import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveSchema } from '../src/model';
import { fixture, op } from './helpers';

test('reads servers with variables, operations and security schemes', async () => {
  const m = await fixture('orders.openapi.yaml');
  assert.equal(m.kind, 'openapi');
  assert.deepEqual(m.servers, ['https://api.example.test/v1']);
  assert.deepEqual(m.operations.map(o => o.id), ['getOrder', 'createOrder']);
  assert.deepEqual(op(m, 'createOrder').security, ['bearerAuth']);
  assert.equal(m.securitySchemes.find(s => s.id === 'key')?.paramName, 'X-Api-Key');
});

test('merges path-level parameters and keeps descriptions as labels', async () => {
  const m = await fixture('orders.openapi.yaml');
  const params = op(m, 'getOrder').parameters;
  const id = params.find(p => p.schema.name === 'orderId')!;
  assert.equal(id.in, 'path');
  assert.equal(id.schema.required, true);
  assert.equal(id.schema.description, 'Order identifier');
  assert.equal(params.find(p => p.schema.name === 'expand')!.schema.type, 'array');
});

test('allOf is merged, readOnly kept, enum descriptions read from x-enum-descriptions and oneOf const', async () => {
  const m = await fixture('orders.openapi.yaml');
  const order = resolveSchema(op(m, 'createOrder').body!.schema, m.defs);
  assert.equal(order.xml?.name, 'order');
  const names = order.properties!.map(p => p.name);
  assert.deepEqual(names.slice(0, 3), ['id', 'status', 'priority']);
  assert.equal(order.properties![0].readOnly, true);
  const status = resolveSchema(order.properties![1], m.defs);
  assert.equal(status.required, true);
  assert.equal(status.enumDescriptions?.PAID, 'Paid in full');
  const priority = resolveSchema(order.properties![2], m.defs);
  assert.deepEqual(priority.enum, [1, 2]);
  assert.equal(priority.enumDescriptions?.['2'], 'High');
});

test('maps, choices and recursive schemas', async () => {
  const m = await fixture('orders.openapi.yaml');
  const order = resolveSchema(op(m, 'createOrder').body!.schema, m.defs);
  const by = (n: string) => order.properties!.find(p => p.name === n)!;
  assert.equal(by('tags').type, 'map');
  assert.equal(by('payment').type, 'choice');
  assert.deepEqual(by('payment').variants!.map(v => v.ref), ['Card', 'Transfer']);
  const category = m.defs.Category;
  assert.equal(category.properties![1].items!.ref, 'Category');
  assert.ok(JSON.stringify(m)); // finite despite recursion
});

test('Swagger 2: host and basePath, body and formData parameters', async () => {
  const m = await fixture('pets.swagger.json');
  assert.deepEqual(m.servers, ['https://pets.example.test/api']);
  assert.equal(op(m, 'addPet').body!.contentType, 'application/json');
  const upload = op(m, 'uploadPhoto');
  assert.equal(upload.body!.contentType, 'multipart/form-data');
  assert.equal(upload.body!.schema.properties!.find(p => p.name === 'file')!.type, 'file');
  assert.equal(op(m, 'listPets').parameters[0].explode, true);
  assert.equal(m.securitySchemes[0].kind, 'basic');
});
