import { FieldSchema, Operation, resolveSchema } from './model';
import { FormValues, SOAP11_ENV, SOAP12_ENV } from './request';
import { XmlElement, firstChild, parseXml } from './xml';
import { elementsToObject, xmlToValue } from './xmlvalue';

const REQUEST_KEYS = new Set(['path', 'query', 'header', 'headers', 'cookie', 'body', 'soapHeaders']);

/**
 * Turns pasted JSON or XML into form values for an operation. Accepted shapes:
 *  - the request body itself (JSON object, XML element or a whole SOAP envelope);
 *  - for operations without a body, an object whose keys are parameter names;
 *  - an exported form: `{ "path": {…}, "query": {…}, "header": {…}, "body": … }`.
 */
export function importValues(text: string, operation: Operation, defs: Record<string, FieldSchema>): FormValues {
  const trimmed = text.replace(/^﻿/, '').trim();
  if (!trimmed) {
    throw new Error('There is nothing to import.');
  }
  if (trimmed.startsWith('<')) {
    return importXml(parseXml(trimmed), operation, defs);
  }
  let data: unknown;
  try {
    data = JSON.parse(trimmed);
  } catch (err) {
    throw new Error('The text is neither valid JSON nor XML: ' + (err as Error).message);
  }
  return importJson(data, operation, defs);
}

function importJson(data: unknown, operation: Operation, defs: Record<string, FieldSchema>): FormValues {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const keys = Object.keys(data);
    if (keys.length && keys.every(k => REQUEST_KEYS.has(k))) {
      const record = data as Record<string, any>;
      return {
        path: record.path,
        query: record.query,
        header: record.header ?? record.headers,
        cookie: record.cookie,
        body: record.body,
        soapHeaders: record.soapHeaders
      };
    }
  }

  if (operation.soap) {
    const input = resolveSchema(operation.soap.input ?? { type: 'object' }, defs);
    const props = input.properties ?? [];
    const record = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined;
    // Either the JSON already names the body elements, or it is the content of the only one.
    if (record && props.some(p => p.name && p.name in record)) {
      return { body: record };
    }
    if (props.length === 1) {
      return { body: { [props[0].name ?? '']: data } };
    }
    return { body: data };
  }

  if (operation.body) {
    return { body: data };
  }

  const values: FormValues = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    for (const param of operation.parameters) {
      const name = param.schema.name ?? '';
      if (name in record) {
        (values[param.in] ??= {})[name] = record[name];
      }
    }
  }
  return values;
}

function importXml(root: XmlElement, operation: Operation, defs: Record<string, FieldSchema>): FormValues {
  if (root.local === 'Envelope' && (root.ns === SOAP11_ENV || root.ns === SOAP12_ENV)) {
    const body = firstChild(root, 'Body', root.ns);
    const header = firstChild(root, 'Header', root.ns);
    const values: FormValues = {};
    if (body) {
      const input = operation.soap?.input;
      values.body = input ? elementsToObject(body, resolveSchema(input, defs), defs) : elementsToObject(body, { type: 'object' }, defs);
    }
    if (header && operation.soap?.headers?.length) {
      values.soapHeaders = elementsToObject(header, { type: 'object', properties: operation.soap.headers }, defs);
    }
    return values;
  }

  if (operation.soap) {
    const input = resolveSchema(operation.soap.input ?? { type: 'object' }, defs);
    const props = input.properties ?? [];
    const match = props.find(p => (p.xml?.name || p.name) === root.local);
    if (match) {
      return { body: { [match.name ?? root.local]: xmlToValue(root, match, defs) } };
    }
    if (props.length === 1) {
      return { body: { [props[0].name ?? '']: xmlToValue(root, props[0], defs) } };
    }
    // A fragment holding several body elements under some wrapper.
    return { body: elementsToObject(root, input, defs) };
  }

  if (operation.body) {
    return { body: xmlToValue(root, operation.body.schema, defs) };
  }
  throw new Error('This operation has no request body to import XML into.');
}
