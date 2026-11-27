import { parse as parseYaml } from 'yaml';
import { DocumentLoader } from './loader';
import {
  ApiModel,
  FieldSchema,
  FieldType,
  Operation,
  Parameter,
  ParamLocation,
  RequestBody,
  ResponseInfo,
  SecurityScheme,
  resolveSchema
} from './model';

type Json = Record<string, any>;

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** Parses JSON or YAML text into an object. */
export function parseStructuredText(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through: YAML is a superset of JSON and reports better errors for near-JSON.
    }
  }
  return parseYaml(text, { maxAliasCount: 1000 });
}

export function looksLikeOpenApi(doc: unknown): doc is Json {
  return !!doc && typeof doc === 'object' && (typeof (doc as Json).openapi === 'string' || typeof (doc as Json).swagger === 'string');
}

function decodePointerSegment(segment: string): string {
  return decodeURIComponent(segment).replace(/~1/g, '/').replace(/~0/g, '~');
}

function walkPointer(doc: unknown, pointer: string): unknown {
  if (!pointer || pointer === '/') {
    return doc;
  }
  let current: any = doc;
  for (const raw of pointer.replace(/^\//, '').split('/')) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = current[decodePointerSegment(raw)];
  }
  return current;
}

/** Collects every document reachable through external `$ref`s, so conversion can run synchronously. */
async function loadExternalDocuments(rootUrl: string, root: unknown, loader: DocumentLoader, warnings: string[]): Promise<Map<string, unknown>> {
  const docs = new Map<string, unknown>([[rootUrl, root]]);
  const queue: Array<[string, unknown]> = [[rootUrl, root]];
  while (queue.length) {
    const [url, doc] = queue.shift()!;
    const targets = new Set<string>();
    const visit = (node: unknown) => {
      if (Array.isArray(node)) {
        node.forEach(visit);
      } else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
          if (key === '$ref' && typeof value === 'string' && !value.startsWith('#')) {
            try {
              targets.add(new URL(value.replace(/#.*$/, ''), url).toString());
            } catch {
              warnings.push('Ignored a reference that is not a valid URL: ' + value);
            }
          } else {
            visit(value);
          }
        }
      }
    };
    visit(doc);
    for (const target of targets) {
      if (docs.has(target)) continue;
      try {
        const loaded = await loader.load(target);
        const parsed = parseStructuredText(loaded.text);
        docs.set(target, parsed);
        queue.push([target, parsed]);
      } catch (err) {
        docs.set(target, undefined);
        warnings.push('Could not load referenced document ' + target + ': ' + (err as Error).message);
      }
    }
  }
  return docs;
}

interface Located {
  node: any;
  url: string;
}

class Converter {
  readonly defs: Record<string, FieldSchema> = {};
  private readonly refKeys = new Map<string, string>();
  private readonly usedKeys = new Set<string>();

  constructor(
    private readonly docs: Map<string, unknown>,
    readonly rootUrl: string,
    readonly warnings: string[],
    readonly swagger2: boolean
  ) {}

  get root(): Json {
    return this.docs.get(this.rootUrl) as Json;
  }

  /** Follows `$ref`s on non-schema objects (parameters, responses, request bodies). */
  deref(node: any, url: string, depth = 0): Located {
    if (node && typeof node === 'object' && typeof node.$ref === 'string' && depth < 32) {
      const { url: targetUrl, pointer } = this.splitRef(node.$ref, url);
      const doc = this.docs.get(targetUrl);
      const target = walkPointer(doc, pointer);
      if (target === undefined) {
        this.warnings.push('Unresolved reference ' + node.$ref);
        return { node: {}, url: targetUrl };
      }
      return this.deref(target, targetUrl, depth + 1);
    }
    return { node: node ?? {}, url };
  }

  private splitRef(ref: string, url: string): { url: string; pointer: string } {
    const hash = ref.indexOf('#');
    const filePart = hash < 0 ? ref : ref.slice(0, hash);
    const pointer = hash < 0 ? '' : ref.slice(hash + 1);
    return { url: filePart ? new URL(filePart, url).toString() : url, pointer };
  }

  private defKeyFor(ref: string, url: string): string {
    const { url: targetUrl, pointer } = this.splitRef(ref, url);
    const absolute = targetUrl + '#' + pointer;
    let key = this.refKeys.get(absolute);
    if (key) return key;
    const segments = pointer.split('/').filter(Boolean);
    const base = segments.length ? decodePointerSegment(segments[segments.length - 1]) : targetUrl.replace(/^.*\//, '');
    key = base;
    for (let i = 2; this.usedKeys.has(key); i++) key = base + '_' + i;
    this.usedKeys.add(key);
    this.refKeys.set(absolute, key);
    const target = walkPointer(this.docs.get(targetUrl), pointer);
    if (target === undefined) {
      this.warnings.push('Unresolved reference ' + ref);
      this.defs[key] = { type: 'any', name: base };
    } else {
      // Placeholder first, so a schema that refers to itself terminates.
      this.defs[key] = { type: 'object', name: base };
      this.defs[key] = this.schema(target, targetUrl);
    }
    return key;
  }

  schema(node: any, url: string, name?: string, depth = 0): FieldSchema {
    if (node === true || node === undefined || node === null) {
      return withName({ type: 'any' }, name);
    }
    if (typeof node !== 'object' || depth > 64) {
      return withName({ type: 'any' }, name);
    }
    if (typeof node.$ref === 'string') {
      const key = this.defKeyFor(node.$ref, url);
      const target = this.defs[key];
      const out: FieldSchema = { type: target.type, ref: key };
      // OpenAPI 3.1 allows siblings next to $ref; description is the useful one.
      if (typeof node.description === 'string') out.description = node.description;
      return withName(out, name);
    }

    if (Array.isArray(node.allOf) && node.allOf.length) {
      return withName(this.mergeAllOf(node, url, depth), name);
    }

    const alternatives = node.oneOf ?? node.anyOf;
    if (Array.isArray(alternatives) && alternatives.length) {
      return withName(this.alternatives(node, alternatives, url, depth), name);
    }

    const out: FieldSchema = { type: this.typeOf(node) };
    copyCommon(out, node);
    if (Array.isArray(node.type) && node.type.includes('null')) out.nullable = true;

    switch (out.type) {
      case 'object': {
        const required: string[] = Array.isArray(node.required) ? node.required : [];
        const props = node.properties && typeof node.properties === 'object' ? Object.entries(node.properties) : [];
        if (props.length) {
          out.properties = props.map(([key, value]) => {
            const field = this.schema(value, url, key, depth + 1);
            if (required.includes(key)) field.required = true;
            return field;
          });
        } else if (node.additionalProperties && node.additionalProperties !== false) {
          out.type = 'map';
          out.items = this.schema(node.additionalProperties, url, undefined, depth + 1);
        } else {
          out.properties = [];
        }
        break;
      }
      case 'array':
        out.items = this.schema(node.items, url, undefined, depth + 1);
        if (out.items.name === undefined && node.items?.xml?.name) out.items.name = node.items.xml.name;
        break;
    }
    readEnumDescriptions(out, node);
    return withName(out, name);
  }

  private typeOf(node: Json): FieldType {
    let type = node.type;
    if (Array.isArray(type)) {
      type = type.find((t: string) => t !== 'null') ?? 'string';
    }
    if (type === 'string' && (node.format === 'binary' || node.contentMediaType === 'application/octet-stream')) return 'file';
    if (type === 'file') return 'file';
    if (type === 'object' || type === 'array' || type === 'string' || type === 'number' || type === 'integer' || type === 'boolean') {
      return type;
    }
    if (node.properties || node.additionalProperties) return 'object';
    if (node.items) return 'array';
    if (Array.isArray(node.enum) && node.enum.length) {
      const first = node.enum.find((v: unknown) => v !== null);
      if (typeof first === 'number') return Number.isInteger(first) ? 'integer' : 'number';
      if (typeof first === 'boolean') return 'boolean';
      return 'string';
    }
    if (node.const !== undefined) return typeof node.const === 'number' ? 'number' : typeof node.const === 'boolean' ? 'boolean' : 'string';
    return 'any';
  }

  private mergeAllOf(node: Json, url: string, depth: number): FieldSchema {
    const merged: FieldSchema = { type: 'object', properties: [] };
    const byName = new Map<string, FieldSchema>();
    let sawObject = false;
    for (const part of node.allOf) {
      const converted = resolveSchema(this.schema(part, url, undefined, depth + 1), this.defs);
      if (converted.type === 'object' || converted.properties) {
        sawObject = true;
        for (const prop of converted.properties ?? []) {
          byName.set(prop.name ?? '', { ...byName.get(prop.name ?? ''), ...prop });
        }
        merged.description ??= converted.description;
        merged.title ??= converted.title;
        if (converted.xml) merged.xml = converted.xml;
      } else if (!sawObject && converted.type !== 'any') {
        // allOf over a non-object schema: usually a $ref plus a description.
        Object.assign(merged, converted, { properties: undefined });
      }
    }
    const required: string[] = Array.isArray(node.required) ? node.required : [];
    if (node.properties) {
      for (const [key, value] of Object.entries(node.properties)) {
        byName.set(key, this.schema(value, url, key, depth + 1));
      }
    }
    for (const key of required) {
      const field = byName.get(key);
      if (field) field.required = true;
    }
    if (merged.type === 'object') merged.properties = [...byName.values()];
    else delete merged.properties;
    copyCommon(merged, node);
    return merged;
  }

  private alternatives(node: Json, list: any[], url: string, depth: number): FieldSchema {
    const nonNull = list.filter(item => !(item && (item.type === 'null' || (Array.isArray(item.enum) && item.enum.length === 1 && item.enum[0] === null))));
    const nullable = nonNull.length !== list.length;

    // The "enum with descriptions" idiom: oneOf: [{const: A, description: …}, …]
    const constants = nonNull.map(item => {
      const resolved = this.deref(item, url).node;
      if (resolved.const !== undefined) return resolved;
      if (Array.isArray(resolved.enum) && resolved.enum.length === 1) return { ...resolved, const: resolved.enum[0] };
      return undefined;
    });
    if (constants.length && constants.every(Boolean)) {
      const values = constants.map(c => c.const);
      const out: FieldSchema = { type: typeof values[0] === 'number' ? (values.every(Number.isInteger) ? 'integer' : 'number') : 'string', enum: values };
      out.enumDescriptions = {};
      for (const c of constants) {
        const text = c.description ?? c.title;
        if (text) out.enumDescriptions[String(c.const)] = text;
      }
      copyCommon(out, node);
      if (nullable) out.nullable = true;
      return out;
    }

    if (nonNull.length === 1) {
      const single = this.schema(nonNull[0], url, undefined, depth + 1);
      copyCommon(single, node);
      if (nullable) single.nullable = true;
      return single;
    }

    const out: FieldSchema = {
      type: 'choice',
      variants: nonNull.map((item, i) => {
        const variant = this.schema(item, url, undefined, depth + 1);
        if (!variant.title) {
          const resolved = variant.ref ? this.defs[variant.ref] : variant;
          variant.title = variant.ref ?? resolved?.title ?? 'Option ' + (i + 1);
        }
        return variant;
      })
    };
    copyCommon(out, node);
    if (nullable) out.nullable = true;
    // Properties listed beside oneOf apply to every variant.
    if (node.properties) {
      const shared = this.schema({ type: 'object', properties: node.properties, required: node.required }, url, undefined, depth + 1);
      out.variants = out.variants!.map(v => {
        const resolved = resolveSchema(v, this.defs);
        if (resolved.type !== 'object') return v;
        return { ...resolved, title: v.title, properties: [...(shared.properties ?? []), ...(resolved.properties ?? [])] };
      });
    }
    return out;
  }
}

function withName(schema: FieldSchema, name: string | undefined): FieldSchema {
  if (name !== undefined) schema.name = name;
  return schema;
}

function copyCommon(out: FieldSchema, node: Json): void {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  out.title = str(node.title) ?? out.title;
  out.description = str(node.description) ?? out.description;
  out.format = str(node.format) ?? out.format;
  out.pattern = str(node.pattern) ?? out.pattern;
  out.minLength = num(node.minLength) ?? out.minLength;
  out.maxLength = num(node.maxLength) ?? out.maxLength;
  out.minimum = num(node.minimum) ?? out.minimum;
  out.maximum = num(node.maximum) ?? out.maximum;
  out.minItems = num(node.minItems) ?? out.minItems;
  out.maxItems = num(node.maxItems) ?? out.maxItems;
  if (node.nullable === true || node['x-nullable'] === true) out.nullable = true;
  if (node.readOnly === true) out.readOnly = true;
  if (node.writeOnly === true) out.writeOnly = true;
  if (node.deprecated === true) out.deprecated = true;
  if (node.default !== undefined) out.default = node.default;
  if (node.example !== undefined) out.example = node.example;
  else if (Array.isArray(node.examples) && node.examples.length) out.example = node.examples[0];
  if (Array.isArray(node.enum)) {
    out.enum = node.enum.filter((v: unknown) => v !== null && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'));
    if (node.enum.includes(null)) out.nullable = true;
  } else if (node.const !== undefined && node.const !== null && typeof node.const !== 'object') {
    out.enum = [node.const];
  }
  if (node.xml && typeof node.xml === 'object') {
    out.xml = {
      name: str(node.xml.name) ?? out.xml?.name ?? '',
      ns: str(node.xml.namespace),
      prefix: str(node.xml.prefix),
      attribute: node.xml.attribute === true || undefined,
      wrapped: node.xml.wrapped === true || undefined
    };
  }
}

/** Reads the vendor extensions that tools use to describe enum values. */
function readEnumDescriptions(out: FieldSchema, node: Json): void {
  if (!out.enum?.length) return;
  const descriptions: Record<string, string> = { ...out.enumDescriptions };
  const fromList = (list: unknown) => {
    if (Array.isArray(list)) {
      list.forEach((text, i) => {
        if (typeof text === 'string' && text && out.enum![i] !== undefined) descriptions[String(out.enum![i])] ??= text;
      });
    } else if (list && typeof list === 'object') {
      for (const [value, text] of Object.entries(list)) {
        if (typeof text === 'string' && text) descriptions[value] ??= text;
      }
    }
  };
  fromList(node['x-enum-descriptions']);
  fromList(node['x-enumDescriptions']);
  fromList(node['x-enum-description']);
  fromList(node['x-ms-enum']?.values?.reduce?.((acc: Json, v: Json) => {
    if (v && v.value !== undefined && v.description) acc[String(v.value)] = v.description;
    return acc;
  }, {}));
  fromList(node['x-enum-varnames'] ?? node['x-enumNames']);
  if (!Object.keys(descriptions).length && typeof node.description === 'string') {
    // Descriptions often list values as "- VALUE: text" or "* `VALUE` - text".
    for (const line of node.description.split(/\r?\n/)) {
      const m = /^\s*[-*]\s*`?([^`:\s]+)`?\s*[:\-–—]\s*(.+)$/.exec(line);
      if (m && out.enum.map(String).includes(m[1])) descriptions[m[1]] = m[2].trim();
    }
  }
  if (Object.keys(descriptions).length) out.enumDescriptions = descriptions;
}

const BODY_PREFERENCE = [
  /^application\/json$/i,
  /\+json$/i,
  /json/i,
  /^application\/x-www-form-urlencoded$/i,
  /^multipart\/form-data$/i,
  /^(application|text)\/xml$/i,
  /\+xml$/i,
  /^text\/plain$/i
];

function pickMediaType(types: string[]): string | undefined {
  for (const pattern of BODY_PREFERENCE) {
    const found = types.find(t => pattern.test(t));
    if (found) return found;
  }
  return types[0];
}

function substituteServerVariables(server: Json): string {
  let url = String(server.url ?? '');
  for (const [name, variable] of Object.entries<Json>(server.variables ?? {})) {
    url = url.split('{' + name + '}').join(String(variable?.default ?? ''));
  }
  return url;
}

function absoluteServer(url: string, specUrl: string): string {
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url.replace(/\/$/, '');
    const base = new URL(specUrl);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return url.replace(/\/$/, '');
    return new URL(url || '/', base).toString().replace(/\/$/, '');
  } catch {
    return url;
  }
}

function serversOf(list: unknown, specUrl: string): string[] | undefined {
  if (!Array.isArray(list) || !list.length) return undefined;
  return list.map(s => absoluteServer(substituteServerVariables(s), specUrl));
}

export async function openApiToModel(doc: Json, specUrl: string, loader: DocumentLoader): Promise<ApiModel> {
  const warnings: string[] = [];
  const docs = await loadExternalDocuments(specUrl, doc, loader, warnings);
  const swagger2 = typeof doc.swagger === 'string';
  const c = new Converter(docs, specUrl, warnings, swagger2);

  let servers: string[];
  if (swagger2) {
    let scheme = Array.isArray(doc.schemes) && doc.schemes.length ? doc.schemes[0] : undefined;
    let host = doc.host;
    try {
      const spec = new URL(specUrl);
      if (spec.protocol === 'http:' || spec.protocol === 'https:') {
        scheme ??= spec.protocol.slice(0, -1);
        host ??= spec.host;
      }
    } catch {
      // Not a URL; keep whatever the document says.
    }
    servers = host ? [(scheme ?? 'https') + '://' + host + (doc.basePath ?? '').replace(/\/$/, '')] : [(doc.basePath ?? '').replace(/\/$/, '')];
  } else {
    servers = serversOf(doc.servers, specUrl) ?? [absoluteServer('/', specUrl)];
  }

  const securitySchemes = readSecuritySchemes(doc, swagger2);
  const globalSecurity = securityIds(doc.security);
  const operations: Operation[] = [];
  const usedIds = new Set<string>();

  for (const [path, rawPathItem] of Object.entries<any>(doc.paths ?? {})) {
    const { node: pathItem, url: pathUrl } = c.deref(rawPathItem, specUrl);
    const pathServers = serversOf(pathItem.servers, specUrl);
    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (!op || typeof op !== 'object') continue;
      try {
        operations.push(convertOperation(c, path, method, op, pathItem, pathUrl, pathServers, globalSecurity, usedIds, doc, specUrl));
      } catch (err) {
        warnings.push('Skipped ' + method.toUpperCase() + ' ' + path + ': ' + (err as Error).message);
      }
    }
  }

  return {
    kind: 'openapi',
    title: doc.info?.title ?? 'API',
    version: doc.info?.version,
    description: doc.info?.description,
    servers,
    operations,
    defs: c.defs,
    securitySchemes,
    warnings,
    source: specUrl
  };
}

function convertOperation(
  c: Converter,
  path: string,
  method: string,
  op: Json,
  pathItem: Json,
  url: string,
  pathServers: string[] | undefined,
  globalSecurity: string[] | undefined,
  usedIds: Set<string>,
  doc: Json,
  specUrl: string
): Operation {
  let id = typeof op.operationId === 'string' && op.operationId ? op.operationId : method.toUpperCase() + ' ' + path;
  for (let i = 2; usedIds.has(id); i++) id = id.replace(/ #\d+$/, '') + ' #' + i;
  usedIds.add(id);

  const merged = new Map<string, Located>();
  for (const raw of [...(pathItem.parameters ?? []), ...(op.parameters ?? [])]) {
    const located = c.deref(raw, url);
    merged.set(located.node.in + ':' + located.node.name, located);
  }

  const parameters: Parameter[] = [];
  const formFields: FieldSchema[] = [];
  let hasFileField = false;
  let body: RequestBody | undefined;

  for (const { node: param, url: paramUrl } of merged.values()) {
    if (!param.name || !param.in) continue;
    if (param.in === 'body') {
      const schema = c.schema(param.schema, paramUrl, param.name);
      if (param.description && !schema.description) schema.description = param.description;
      const consumes: string[] = op.consumes ?? doc.consumes ?? ['application/json'];
      const contentType = pickMediaType(consumes) ?? 'application/json';
      body = { contentType, alternatives: consumes.filter(t => t !== contentType), schema, required: param.required === true };
      continue;
    }
    let schema: FieldSchema;
    if (c.swagger2) {
      // In Swagger 2 the parameter itself carries the schema keywords.
      const { name: _n, in: _i, required: _r, description: _d, ...keywords } = param;
      schema = c.schema(keywords, paramUrl, param.name);
    } else if (param.schema) {
      schema = c.schema(param.schema, paramUrl, param.name);
    } else if (param.content && typeof param.content === 'object') {
      const media = Object.values<any>(param.content)[0];
      schema = c.schema(media?.schema, paramUrl, param.name);
    } else {
      schema = { type: 'string', name: param.name };
    }
    if (typeof param.description === 'string' && param.description.trim()) schema.description = param.description.trim();
    if (param.required === true || param.in === 'path') schema.required = true;
    if (param.deprecated === true) schema.deprecated = true;
    if (param.example !== undefined) schema.example = param.example;
    if (param.in === 'formData') {
      if (schema.type === 'file') hasFileField = true;
      formFields.push(schema);
      continue;
    }
    if (!['path', 'query', 'header', 'cookie'].includes(param.in)) continue;
    const explode = c.swagger2 ? param.collectionFormat === 'multi' : param.explode ?? (param.style === undefined || param.style === 'form');
    parameters.push({ in: param.in as ParamLocation, schema, explode });
  }

  if (formFields.length) {
    const consumes: string[] = op.consumes ?? doc.consumes ?? [];
    const contentType = hasFileField || consumes.includes('multipart/form-data') ? 'multipart/form-data' : 'application/x-www-form-urlencoded';
    body = { contentType, schema: { type: 'object', properties: formFields }, required: formFields.some(f => f.required) };
  }

  if (!c.swagger2 && op.requestBody) {
    const { node: requestBody, url: bodyUrl } = c.deref(op.requestBody, url);
    const content = requestBody.content && typeof requestBody.content === 'object' ? requestBody.content : {};
    const types = Object.keys(content);
    const contentType = pickMediaType(types);
    if (contentType) {
      const media = content[contentType] ?? {};
      const schema = media.schema
        ? c.schema(media.schema, bodyUrl)
        : { type: (/octet-stream|image\/|audio\/|video\/|pdf/i.test(contentType) ? 'file' : 'string') as FieldType };
      if (requestBody.description && !schema.description) schema.description = requestBody.description;
      if (media.example !== undefined && schema.example === undefined) schema.example = media.example;
      body = { contentType, alternatives: types.filter(t => t !== contentType), schema, required: requestBody.required === true };
    }
  }

  const responses: ResponseInfo[] = [];
  for (const [status, raw] of Object.entries<any>(op.responses ?? {})) {
    const { node: response, url: responseUrl } = c.deref(raw, url);
    const info: ResponseInfo = { status, description: response.description };
    if (c.swagger2) {
      if (response.schema) {
        info.schema = c.schema(response.schema, responseUrl);
        info.contentType = pickMediaType(op.produces ?? doc.produces ?? ['application/json']);
      }
    } else if (response.content && typeof response.content === 'object') {
      const types = Object.keys(response.content);
      const contentType = pickMediaType(types);
      if (contentType) {
        info.contentType = contentType;
        if (response.content[contentType]?.schema) info.schema = c.schema(response.content[contentType].schema, responseUrl);
      }
    }
    responses.push(info);
  }

  return {
    id,
    method: method.toUpperCase(),
    path,
    summary: op.summary,
    description: op.description,
    tag: Array.isArray(op.tags) && op.tags.length ? String(op.tags[0]) : 'default',
    deprecated: op.deprecated === true || undefined,
    parameters,
    body,
    responses,
    security: securityIds(op.security) ?? globalSecurity,
    servers: c.swagger2 ? undefined : serversOf(op.servers, specUrl) ?? pathServers
  };
}

function securityIds(list: unknown): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const ids = new Set<string>();
  for (const requirement of list) {
    if (requirement && typeof requirement === 'object') Object.keys(requirement).forEach(k => ids.add(k));
  }
  return [...ids];
}

function readSecuritySchemes(doc: Json, swagger2: boolean): SecurityScheme[] {
  const source: Json = swagger2 ? doc.securityDefinitions ?? {} : doc.components?.securitySchemes ?? {};
  const out: SecurityScheme[] = [];
  for (const [id, raw] of Object.entries<any>(source)) {
    if (!raw || typeof raw !== 'object') continue;
    const scheme: SecurityScheme = { id, kind: 'other', description: raw.description };
    const type = String(raw.type ?? '').toLowerCase();
    if (type === 'http' && String(raw.scheme).toLowerCase() === 'bearer') {
      scheme.kind = 'bearer';
      scheme.bearerFormat = raw.bearerFormat;
    } else if ((type === 'http' && String(raw.scheme).toLowerCase() === 'basic') || type === 'basic') {
      scheme.kind = 'basic';
    } else if (type === 'apikey') {
      scheme.kind = 'apiKey';
      scheme.in = raw.in;
      scheme.paramName = raw.name;
    } else if (type === 'oauth2') {
      scheme.kind = 'oauth2';
    } else if (type === 'openidconnect') {
      scheme.kind = 'openIdConnect';
    }
    out.push(scheme);
  }
  return out;
}
