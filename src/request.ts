import { FieldSchema, Operation, resolveSchema } from './model';
import { XmlOutNode, XmlWriter, parseXml } from './xml';
import { valueToXml } from './xmlvalue';

export const SOAP11_ENV = 'http://schemas.xmlsoap.org/soap/envelope/';
export const SOAP12_ENV = 'http://www.w3.org/2003/05/soap-envelope';
export const WSSE_NS = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
export const WSU_NS = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const PASSWORD_TEXT = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText';

export type AuthType = 'none' | 'bearer' | 'basic' | 'apiKey' | 'saml' | 'wsseUsername';

export interface SamlConfig {
  assertion: string;
  /** Where the assertion goes: a WS-Security SOAP header, the Authorization header, or a custom header. */
  placement: 'wsse' | 'authorization' | 'header';
  /** Authorization scheme for placement 'authorization', e.g. SAML or Bearer. */
  scheme?: string;
  headerName?: string;
  encoding?: 'base64' | 'base64url' | 'raw';
  mustUnderstand?: boolean;
}

export interface AuthConfig {
  type: AuthType;
  token?: string;
  /** Scheme written before the token; defaults to Bearer. */
  tokenPrefix?: string;
  username?: string;
  password?: string;
  apiKeyName?: string;
  apiKeyIn?: 'header' | 'query' | 'cookie';
  apiKeyValue?: string;
  saml?: SamlConfig;
}

export interface FormValues {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  header?: Record<string, unknown>;
  cookie?: Record<string, unknown>;
  body?: unknown;
  /** SOAP header elements, keyed by element name. */
  soapHeaders?: Record<string, unknown>;
}

export interface FileRef {
  $file: string;
  name?: string;
}

export interface BuildInput {
  operation: Operation;
  defs: Record<string, FieldSchema>;
  baseUrl: string;
  values: FormValues;
  contentType?: string;
  auth: AuthConfig;
  headers: Array<[string, string]>;
}

export interface BuiltRequest {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body?: Buffer | string;
  /** Text shown in the request preview (binary parts are summarised). */
  bodyPreview?: string;
}

export type FileReader = (path: string) => Promise<Buffer>;

export function isFileRef(value: unknown): value is FileRef {
  return !!value && typeof value === 'object' && typeof (value as FileRef).$file === 'string';
}

function hasHeader(headers: Array<[string, string]>, name: string): boolean {
  const lower = name.toLowerCase();
  return headers.some(([key]) => key.toLowerCase() === lower);
}

function scalarString(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function joinUrl(base: string, path: string): string {
  if (!path) return base;
  if (!base) return path;
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}

export function encodeBase64(text: string, variant: 'base64' | 'base64url' = 'base64'): string {
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  return variant === 'base64url' ? encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : encoded;
}

/** Removes the XML declaration and surrounding whitespace from a pasted assertion. */
export function normaliseAssertion(assertion: string): string {
  return assertion.replace(/^﻿/, '').trim().replace(/^<\?xml[^>]*\?>\s*/i, '');
}

export async function buildRequest(input: BuildInput, readFile: FileReader): Promise<BuiltRequest> {
  const { operation, auth } = input;
  const values = input.values ?? {};
  const headers: Array<[string, string]> = [];
  const query: Array<[string, string]> = [];
  const cookies: string[] = [];

  let path = operation.soap ? '' : operation.path;
  for (const param of operation.parameters) {
    const name = param.schema.name ?? '';
    const bucket = (values[param.in] ?? {}) as Record<string, unknown>;
    const value = bucket[name];
    if (value === undefined || value === '') {
      if (param.in === 'path') path = path.split('{' + name + '}').join('');
      continue;
    }
    switch (param.in) {
      case 'path': {
        const text = Array.isArray(value) ? value.map(scalarString).join(',') : scalarString(value);
        path = path.split('{' + name + '}').join(encodeURIComponent(text));
        break;
      }
      case 'query':
        if (Array.isArray(value)) {
          if (param.explode === false) query.push([name, value.map(scalarString).join(',')]);
          else value.forEach(item => query.push([name, scalarString(item)]));
        } else if (value && typeof value === 'object' && param.explode !== false) {
          for (const [key, item] of Object.entries(value)) if (item !== undefined) query.push([key, scalarString(item)]);
        } else {
          query.push([name, scalarString(value)]);
        }
        break;
      case 'header':
        headers.push([name, Array.isArray(value) ? value.map(scalarString).join(',') : scalarString(value)]);
        break;
      case 'cookie':
        cookies.push(name + '=' + encodeURIComponent(scalarString(value)));
        break;
    }
  }

  // Authentication
  let samlHeader: XmlOutNode | undefined;
  switch (auth.type) {
    case 'bearer':
      if (auth.token?.trim()) {
        const prefix = (auth.tokenPrefix ?? 'Bearer').trim();
        headers.push(['Authorization', (prefix ? prefix + ' ' : '') + auth.token.trim()]);
      }
      break;
    case 'basic':
      if (auth.username || auth.password) {
        headers.push(['Authorization', 'Basic ' + encodeBase64((auth.username ?? '') + ':' + (auth.password ?? ''))]);
      }
      break;
    case 'apiKey':
      if (auth.apiKeyName && auth.apiKeyValue) {
        if (auth.apiKeyIn === 'query') query.push([auth.apiKeyName, auth.apiKeyValue]);
        else if (auth.apiKeyIn === 'cookie') cookies.push(auth.apiKeyName + '=' + encodeURIComponent(auth.apiKeyValue));
        else headers.push([auth.apiKeyName, auth.apiKeyValue]);
      }
      break;
    case 'saml': {
      const saml = auth.saml;
      const assertion = saml ? normaliseAssertion(saml.assertion ?? '') : '';
      if (!saml || !assertion) break;
      const encode = (text: string) => (saml.encoding === 'raw' ? text.replace(/\s*\n\s*/g, '') : encodeBase64(text, saml.encoding ?? 'base64'));
      if (saml.placement === 'wsse' && operation.soap) {
        parseXml(assertion); // throws a readable error if the assertion is not well-formed
        samlHeader = { local: 'Security', ns: WSSE_NS, raw: assertion };
        if (saml.mustUnderstand !== false) {
          samlHeader.attrs = [{ local: 'mustUnderstand', ns: operation.soap.version === '1.2' ? SOAP12_ENV : SOAP11_ENV, value: operation.soap.version === '1.2' ? 'true' : '1' }];
        }
      } else if (saml.placement === 'header' && saml.headerName?.trim()) {
        headers.push([saml.headerName.trim(), encode(assertion)]);
      } else {
        headers.push(['Authorization', ((saml.scheme ?? 'SAML').trim() + ' ' + encode(assertion)).trim()]);
      }
      break;
    }
  }

  if (cookies.length) headers.push(['Cookie', cookies.join('; ')]);

  let url = operation.soap ? input.baseUrl : joinUrl(input.baseUrl, path);
  if (query.length) {
    const qs = query.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
    url += (url.includes('?') ? '&' : '?') + qs;
  }

  let body: Buffer | string | undefined;
  let bodyPreview: string | undefined;
  let contentType: string | undefined;

  if (operation.soap) {
    const soap = operation.soap;
    const envNs = soap.version === '1.2' ? SOAP12_ENV : SOAP11_ENV;
    const headerChildren: XmlOutNode[] = [];
    if (samlHeader) headerChildren.push(samlHeader);
    if (auth.type === 'wsseUsername' && auth.username) {
      headerChildren.push({
        local: 'Security',
        ns: WSSE_NS,
        children: [{
          local: 'UsernameToken',
          ns: WSSE_NS,
          children: [
            { local: 'Username', ns: WSSE_NS, text: auth.username },
            { local: 'Password', ns: WSSE_NS, attrs: [{ local: 'Type', value: PASSWORD_TEXT }], text: auth.password ?? '' }
          ]
        }]
      });
    }
    for (const field of soap.headers ?? []) {
      const value = values.soapHeaders?.[field.name ?? ''];
      if (value !== undefined) headerChildren.push(...valueToXml(value, field, input.defs));
    }
    const bodyValue = (values.body ?? {}) as Record<string, unknown>;
    const bodyChildren: XmlOutNode[] = [];
    for (const field of resolveSchema(soap.input ?? { type: 'object' }, input.defs).properties ?? []) {
      const value = bodyValue[field.name ?? ''];
      // Required body elements are always written, even when empty, so the server sees the operation.
      bodyChildren.push(...valueToXml(value === undefined ? (field.required ? {} : undefined) : value, field, input.defs));
    }
    const envelope: XmlOutNode = {
      local: 'Envelope',
      ns: envNs,
      children: [
        ...(headerChildren.length ? [{ local: 'Header', ns: envNs, children: headerChildren }] : []),
        { local: 'Body', ns: envNs, children: bodyChildren }
      ]
    };
    const writer = new XmlWriter({ soapenv: envNs, wsse: WSSE_NS, wsu: WSU_NS, xsi: 'http://www.w3.org/2001/XMLSchema-instance' });
    body = '<?xml version="1.0" encoding="UTF-8"?>\n' + writer.write(envelope);
    bodyPreview = body;
    if (soap.version === '1.2') {
      contentType = 'application/soap+xml; charset=utf-8' + (soap.action ? '; action="' + soap.action + '"' : '');
    } else {
      contentType = 'text/xml; charset=utf-8';
      if (!hasHeader(input.headers, 'SOAPAction')) headers.push(['SOAPAction', '"' + (soap.action ?? '') + '"']);
    }
  } else if (operation.body && values.body !== undefined) {
    const type = input.contentType || operation.body.contentType;
    const schema = operation.body.schema;
    const value = values.body;
    if (/json/i.test(type)) {
      body = JSON.stringify(value, null, 2);
      contentType = type;
    } else if (/xml/i.test(type)) {
      const resolved = resolveSchema(schema, input.defs);
      const rootName = schema.xml?.name || resolved.xml?.name || schema.ref || schema.name || 'root';
      const nodes = valueToXml(value, { ...schema, name: rootName, xml: { ...(resolved.xml ?? {}), ...(schema.xml ?? {}), name: rootName } }, input.defs);
      const writer = new XmlWriter();
      body = '<?xml version="1.0" encoding="UTF-8"?>\n' + nodes.map(n => writer.write(n)).join('\n');
      contentType = type;
    } else if (/x-www-form-urlencoded/i.test(type)) {
      body = flattenForm(value).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
      contentType = type;
    } else if (/multipart\/form-data/i.test(type)) {
      const built = await buildMultipart(value, readFile);
      body = built.body;
      bodyPreview = built.preview;
      contentType = 'multipart/form-data; boundary=' + built.boundary;
    } else if (isFileRef(value)) {
      body = await readFile(value.$file);
      bodyPreview = '[file ' + (value.name ?? value.$file) + ', ' + body.length + ' bytes]';
      contentType = type;
    } else {
      body = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
      contentType = type;
    }
    if (bodyPreview === undefined && typeof body === 'string') bodyPreview = body;
  }

  // User-defined headers come last so they can override anything generated above.
  const finalHeaders: Array<[string, string]> = [];
  if (contentType && !hasHeader(input.headers, 'Content-Type')) finalHeaders.push(['Content-Type', contentType]);
  if (!hasHeader(input.headers, 'Accept') && !hasHeader(headers, 'Accept')) {
    const accept = operation.soap ? (operation.soap.version === '1.2' ? 'application/soap+xml' : 'text/xml') : acceptFor(operation);
    if (accept) finalHeaders.push(['Accept', accept]);
  }
  const overridden = new Set(input.headers.map(([k]) => k.toLowerCase()));
  finalHeaders.push(...headers.filter(([k]) => !overridden.has(k.toLowerCase())));
  finalHeaders.push(...input.headers.filter(([k]) => k.trim()));

  return { method: operation.method, url, headers: finalHeaders, body, bodyPreview };
}

function acceptFor(operation: Operation): string | undefined {
  const types = [...new Set(operation.responses.map(r => r.contentType).filter((t): t is string => !!t))];
  return types.length ? types.join(', ') : undefined;
}

/** Flattens nested values into form fields: `a[b]=1`, repeated keys for arrays. */
export function flattenForm(value: unknown, prefix = ''): Array<[string, string]> {
  if (value === undefined) return [];
  if (Array.isArray(value)) {
    return value.flatMap(item => (item && typeof item === 'object' ? flattenForm(item, prefix) : [[prefix, scalarString(item)] as [string, string]]));
  }
  if (value && typeof value === 'object' && !isFileRef(value)) {
    return Object.entries(value).flatMap(([key, item]) => flattenForm(item, prefix ? prefix + '[' + key + ']' : key));
  }
  return prefix ? [[prefix, scalarString(value)]] : [];
}

async function buildMultipart(value: unknown, readFile: FileReader): Promise<{ body: Buffer; preview: string; boundary: string }> {
  const boundary = '----VisualApiClient' + Math.random().toString(16).slice(2) + Date.now().toString(16);
  const chunks: Buffer[] = [];
  const preview: string[] = [];
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const quote = (s: string) => s.replace(/["\r\n]/g, c => (c === '"' ? '%22' : ' '));
  for (const [key, item] of Object.entries(record)) {
    const items = Array.isArray(item) ? item : [item];
    for (const part of items) {
      if (part === undefined) continue;
      if (isFileRef(part)) {
        const content = await readFile(part.$file);
        const fileName = part.name ?? part.$file.replace(/^.*[\\/]/, '');
        const head = '--' + boundary + '\r\nContent-Disposition: form-data; name="' + quote(key) + '"; filename="' + quote(fileName) + '"\r\nContent-Type: application/octet-stream\r\n\r\n';
        chunks.push(Buffer.from(head, 'utf8'), content, Buffer.from('\r\n', 'utf8'));
        preview.push(head + '[file ' + fileName + ', ' + content.length + ' bytes]\r\n');
      } else {
        const text = typeof part === 'object' ? JSON.stringify(part) : String(part);
        const contentTypeLine = typeof part === 'object' ? 'Content-Type: application/json\r\n' : '';
        const segment = '--' + boundary + '\r\nContent-Disposition: form-data; name="' + quote(key) + '"\r\n' + contentTypeLine + '\r\n' + text + '\r\n';
        chunks.push(Buffer.from(segment, 'utf8'));
        preview.push(segment);
      }
    }
  }
  const tail = '--' + boundary + '--\r\n';
  chunks.push(Buffer.from(tail, 'utf8'));
  preview.push(tail);
  return { body: Buffer.concat(chunks), preview: preview.join(''), boundary };
}

/** A curl command equivalent to the request, for copying into a terminal. */
export function toCurl(request: BuiltRequest): string {
  const q = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
  const parts = ['curl', '-X', request.method, q(request.url)];
  for (const [key, value] of request.headers) parts.push('-H', q(key + ': ' + value));
  if (request.bodyPreview !== undefined && request.bodyPreview !== '') parts.push('--data-binary', q(request.bodyPreview));
  return parts.join(' ');
}
