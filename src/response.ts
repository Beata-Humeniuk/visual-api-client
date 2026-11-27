import { FieldSchema, Operation, ResponseInfo } from './model';
import { SOAP11_ENV, SOAP12_ENV } from './request';
import { XmlElement, firstChild, parseXml, prettyXml } from './xml';
import { elementsToObject, genericXmlValue, xmlToValue } from './xmlvalue';

export interface SoapFault {
  code?: string;
  message?: string;
  detail?: unknown;
}

export interface ReadableResponse {
  format: 'json' | 'xml' | 'text' | 'binary' | 'empty';
  /** Body as text, pretty-printed when it is JSON or XML. */
  pretty: string;
  /** Structured value for the readable view, when the body could be parsed. */
  value?: unknown;
  /** Schema the readable view labels the value with. */
  schema?: FieldSchema;
  /** Description of the matched response code from the spec. */
  statusDescription?: string;
  fault?: SoapFault;
  parseError?: string;
}

/** Finds the documented response for a status code: exact match, then 2XX-style ranges, then default. */
export function matchResponse(operation: Operation, status: number): ResponseInfo | undefined {
  const code = String(status);
  return (
    operation.responses.find(r => r.status === code) ??
    operation.responses.find(r => r.status.toUpperCase() === code[0] + 'XX') ??
    operation.responses.find(r => r.status === 'default')
  );
}

function isBinary(contentType: string, body: Buffer): boolean {
  if (/json|xml|text|javascript|html|csv|yaml|x-www-form-urlencoded/i.test(contentType)) return false;
  if (/image\/|audio\/|video\/|octet-stream|pdf|zip|protobuf/i.test(contentType)) return true;
  const sample = body.subarray(0, 512);
  return sample.includes(0);
}

export function readResponse(operation: Operation | undefined, defs: Record<string, FieldSchema>, status: number, contentType: string, text: string, body: Buffer): ReadableResponse {
  const documented = operation ? matchResponse(operation, status) : undefined;
  const base = { statusDescription: documented?.description };
  if (!body.length) {
    return { ...base, format: 'empty', pretty: '' };
  }
  if (isBinary(contentType, body)) {
    return { ...base, format: 'binary', pretty: '[' + body.length + ' bytes of ' + (contentType || 'binary data') + ']' };
  }
  const trimmed = text.trim();
  const looksJson = /json/i.test(contentType) || ((trimmed.startsWith('{') || trimmed.startsWith('[')) && !/xml|html/i.test(contentType));
  if (looksJson) {
    try {
      const value = JSON.parse(trimmed);
      return { ...base, format: 'json', pretty: JSON.stringify(value, null, 2), value, schema: documented?.schema };
    } catch (err) {
      if (/json/i.test(contentType)) {
        return { ...base, format: 'text', pretty: text, parseError: 'The body is not valid JSON: ' + (err as Error).message };
      }
    }
  }
  const looksXml = /xml/i.test(contentType) || (trimmed.startsWith('<') && !/html/i.test(contentType));
  if (looksXml) {
    let root: XmlElement;
    try {
      root = parseXml(trimmed);
    } catch (err) {
      return { ...base, format: 'text', pretty: text, parseError: 'The body is not well-formed XML: ' + (err as Error).message };
    }
    const pretty = prettyXml(trimmed);
    if (root.local === 'Envelope' && (root.ns === SOAP11_ENV || root.ns === SOAP12_ENV)) {
      const bodyEl = firstChild(root, 'Body', root.ns);
      const faultEl = bodyEl && firstChild(bodyEl, 'Fault', root.ns);
      if (faultEl) {
        return { ...base, format: 'xml', pretty, fault: readFault(faultEl, root.ns) };
      }
      const outputSchema = operation?.soap?.output;
      const value = bodyEl ? (outputSchema ? elementsToObject(bodyEl, outputSchemaResolved(outputSchema), defs) : genericXmlValue(bodyEl)) : undefined;
      return { ...base, format: 'xml', pretty, value, schema: outputSchema };
    }
    const schema = documented?.schema;
    const value = schema ? xmlToValue(root, schema, defs) : genericXmlValue(root);
    return { ...base, format: 'xml', pretty, value: schema ? value : { [root.local]: value }, schema };
  }
  return { ...base, format: 'text', pretty: text };
}

function outputSchemaResolved(schema: FieldSchema): FieldSchema {
  return schema.type === 'object' ? schema : { type: 'object', properties: [schema] };
}

function readFault(fault: XmlElement, envNs: string): SoapFault {
  if (envNs === SOAP12_ENV) {
    const code = firstChild(fault, 'Code', envNs);
    const value = code && firstChild(code, 'Value', envNs);
    const reason = firstChild(fault, 'Reason', envNs);
    const text = reason && firstChild(reason, 'Text', envNs);
    const detail = firstChild(fault, 'Detail', envNs);
    return { code: value?.text.trim(), message: text?.text.trim(), detail: detail ? genericXmlValue(detail) : undefined };
  }
  const code = fault.children.find(c => c.local === 'faultcode');
  const message = fault.children.find(c => c.local === 'faultstring');
  const detail = fault.children.find(c => c.local === 'detail');
  return { code: code?.text.trim(), message: message?.text.trim(), detail: detail ? genericXmlValue(detail) : undefined };
}
