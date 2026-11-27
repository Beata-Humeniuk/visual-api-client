import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { XmlWriter, parseXml, prettyXml, resolveQName } from '../src/xml';

test('parses namespaces, attributes, entities and CDATA', () => {
  const root = parseXml('<?xml version="1.0"?><a:root xmlns:a="urn:a" x="1 &amp; 2"><a:b>t&lt;x&#65;</a:b><c><![CDATA[<raw>]]></c><!-- c --></a:root>');
  assert.equal(root.local, 'root');
  assert.equal(root.ns, 'urn:a');
  assert.equal(root.attrs[0].value, '1 & 2');
  assert.equal(root.children[0].text, 't<xA');
  assert.equal(root.children[1].ns, '');
  assert.equal(root.children[1].text, '<raw>');
  assert.deepEqual(resolveQName(root, 'a:Type'), { ns: 'urn:a', local: 'Type' });
});

test('rejects DTDs, mismatched tags and undeclared prefixes', () => {
  assert.throws(() => parseXml('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>'), /DTD/);
  assert.throws(() => parseXml('<a><b></a>'), /Unexpected end tag/);
  assert.throws(() => parseXml('<p:a/>'), /Undeclared/);
});

test('writer declares each namespace once and escapes text', () => {
  const xml = new XmlWriter({ s: 'urn:s' }).write({ local: 'Env', ns: 'urn:s', children: [{ local: 'v', ns: 'urn:x', text: 'a<b', attrs: [{ local: 'k', value: '"q"' }] }] });
  assert.match(xml, /^<s:Env xmlns:s="urn:s">/);
  assert.match(xml, /<ns1:v xmlns:ns1="urn:x" k="&quot;q&quot;">a&lt;b<\/ns1:v>/);
});

test('prettyXml indents and leaves malformed input alone', () => {
  assert.equal(prettyXml('<a><b>1</b></a>'), '<a>\n  <b>1</b>\n</a>');
  assert.equal(prettyXml('<a>'), '<a>');
});
