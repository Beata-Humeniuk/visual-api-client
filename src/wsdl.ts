import { DocumentLoader } from './loader';
import { ApiModel, FieldSchema, Operation, SoapInfo } from './model';
import { XmlElement, attr, childrenNamed, firstChild, parseXml, resolveQName } from './xml';

export const WSDL_NS = 'http://schemas.xmlsoap.org/wsdl/';
export const XSD_NS = 'http://www.w3.org/2001/XMLSchema';
const SOAP11_BINDING_NS = 'http://schemas.xmlsoap.org/wsdl/soap/';
const SOAP12_BINDING_NS = 'http://schemas.xmlsoap.org/wsdl/soap12/';

export function looksLikeWsdl(root: XmlElement): boolean {
  return root.local === 'definitions' && root.ns === WSDL_NS;
}

type QKey = string;
const qkey = (ns: string, local: string): QKey => '{' + ns + '}' + local;

interface SchemaInfo {
  el: XmlElement;
  tns: string;
  elementQualified: boolean;
  attributeQualified: boolean;
}

interface Located {
  el: XmlElement;
  schema: SchemaInfo;
}

const INTEGER_TYPES = new Set([
  'int', 'integer', 'long', 'short', 'byte', 'nonNegativeInteger', 'nonPositiveInteger', 'positiveInteger',
  'negativeInteger', 'unsignedInt', 'unsignedLong', 'unsignedShort', 'unsignedByte'
]);
const NUMBER_TYPES = new Set(['decimal', 'float', 'double']);
const FORMATS: Record<string, string> = {
  date: 'date',
  dateTime: 'date-time',
  time: 'time',
  duration: 'duration',
  base64Binary: 'byte',
  hexBinary: 'hex',
  anyURI: 'uri',
  gYear: 'year',
  int: 'int32',
  long: 'int64',
  float: 'float',
  double: 'double'
};

function builtin(local: string): FieldSchema {
  if (local === 'anyType' || local === 'anySimpleType') return { type: 'any' };
  if (local === 'boolean') return { type: 'boolean' };
  const out: FieldSchema = { type: INTEGER_TYPES.has(local) ? 'integer' : NUMBER_TYPES.has(local) ? 'number' : 'string' };
  if (FORMATS[local]) out.format = FORMATS[local];
  if (local === 'positiveInteger') out.minimum = 1;
  if (local.startsWith('unsigned') || local === 'nonNegativeInteger') out.minimum = 0;
  return out;
}

export function documentation(el: XmlElement): string | undefined {
  const annotation = firstChild(el, 'annotation', XSD_NS);
  const texts = (annotation ? childrenNamed(annotation, 'documentation', XSD_NS) : childrenNamed(el, 'documentation', WSDL_NS))
    .map(d => d.text.trim())
    .filter(Boolean);
  return texts.length ? texts.join('\n') : undefined;
}

class SchemaSet {
  readonly elements = new Map<QKey, Located>();
  readonly complexTypes = new Map<QKey, Located>();
  readonly simpleTypes = new Map<QKey, Located>();
  readonly groups = new Map<QKey, Located>();
  readonly attributeGroups = new Map<QKey, Located>();
  readonly attributes = new Map<QKey, Located>();
  readonly defs: Record<string, FieldSchema> = {};
  private readonly defKeys = new Map<QKey, string>();
  private readonly usedKeys = new Set<string>();

  constructor(readonly warnings: string[]) {}

  add(schema: SchemaInfo): void {
    for (const child of schema.el.children) {
      if (child.ns !== XSD_NS) continue;
      const name = attr(child, 'name');
      if (!name) continue;
      const key = qkey(schema.tns, name);
      const located = { el: child, schema };
      switch (child.local) {
        case 'element': this.elements.set(key, located); break;
        case 'complexType': this.complexTypes.set(key, located); break;
        case 'simpleType': this.simpleTypes.set(key, located); break;
        case 'group': this.groups.set(key, located); break;
        case 'attributeGroup': this.attributeGroups.set(key, located); break;
        case 'attribute': this.attributes.set(key, located); break;
      }
    }
  }

  /** A global element as a field: name, namespace and content. */
  globalElement(ns: string, local: string): FieldSchema {
    const found = this.elements.get(qkey(ns, local));
    if (!found) {
      this.warnings.push('Element {' + ns + '}' + local + ' is not defined in the schemas');
      return { type: 'any', name: local, xml: { name: local, ns: ns || undefined } };
    }
    return this.element(found.el, found.schema, true);
  }

  /** A type reference (from a part's type= or an element's type=). */
  typeRef(context: XmlElement, qname: string): FieldSchema {
    const { ns, local } = resolveQName(context, qname);
    if (ns === XSD_NS) return builtin(local);
    const key = qkey(ns, local);
    const complex = this.complexTypes.get(key);
    if (complex) {
      return { type: 'object', ref: this.defKey(key, local, () => this.complexType(complex.el, complex.schema)) };
    }
    const simple = this.simpleTypes.get(key);
    if (simple) {
      return this.simpleType(simple.el, simple.schema);
    }
    this.warnings.push('Type ' + qname + ' is not defined in the schemas');
    return { type: 'string' };
  }

  private defKey(key: QKey, local: string, build: () => FieldSchema): string {
    let name = this.defKeys.get(key);
    if (name) return name;
    name = local;
    for (let i = 2; this.usedKeys.has(name); i++) name = local + '_' + i;
    this.usedKeys.add(name);
    this.defKeys.set(key, name);
    this.defs[name] = { type: 'object', properties: [] };
    this.defs[name] = build();
    return name;
  }

  element(el: XmlElement, schema: SchemaInfo, global: boolean, depth = 0): FieldSchema {
    const ref = attr(el, 'ref');
    let field: FieldSchema;
    if (ref) {
      const { ns, local } = resolveQName(el, ref);
      const target = this.elements.get(qkey(ns, local));
      field = target ? this.element(target.el, target.schema, true, depth + 1) : { type: 'any', name: local, xml: { name: local, ns: ns || undefined } };
      const doc = documentation(el);
      if (doc) field.description = doc;
    } else {
      const name = attr(el, 'name') ?? 'element';
      const typeName = attr(el, 'type');
      const inlineComplex = firstChild(el, 'complexType', XSD_NS);
      const inlineSimple = firstChild(el, 'simpleType', XSD_NS);
      if (typeName) field = this.typeRef(el, typeName);
      else if (inlineComplex) field = this.complexType(inlineComplex, schema, depth + 1);
      else if (inlineSimple) field = this.simpleType(inlineSimple, schema);
      else field = { type: 'any' };
      field = { ...field, name };
      const qualified = global || (attr(el, 'form') ? attr(el, 'form') === 'qualified' : schema.elementQualified);
      field.xml = { name, ns: qualified && schema.tns ? schema.tns : undefined };
      const doc = documentation(el);
      if (doc) field.description = doc;
      if (attr(el, 'nillable') === 'true') field.nullable = true;
      const def = attr(el, 'default') ?? attr(el, 'fixed');
      if (def !== undefined) field.default = def;
    }
    if (global) return field;

    const minOccurs = attr(el, 'minOccurs') ?? '1';
    const maxOccurs = attr(el, 'maxOccurs') ?? '1';
    if (maxOccurs === 'unbounded' || Number(maxOccurs) > 1) {
      const items = { ...field, required: undefined };
      return {
        type: 'array',
        name: field.name,
        description: field.description,
        items,
        minItems: Number(minOccurs) || undefined,
        maxItems: maxOccurs === 'unbounded' ? undefined : Number(maxOccurs),
        required: Number(minOccurs) > 0 || undefined,
        xml: field.xml
      };
    }
    if (minOccurs !== '0') field.required = true;
    return field;
  }

  complexType(el: XmlElement, schema: SchemaInfo, depth = 0): FieldSchema {
    const out: FieldSchema = { type: 'object', properties: [] };
    const doc = documentation(el);
    if (doc) out.description = doc;
    if (depth > 48) return out;
    this.content(el, schema, out, depth);
    return out;
  }

  /** Reads particles and attributes of a complexType (or an extension / restriction) into `out`. */
  private content(el: XmlElement, schema: SchemaInfo, out: FieldSchema, depth: number, optional = false): void {
    for (const child of el.children) {
      if (child.ns !== XSD_NS) continue;
      switch (child.local) {
        case 'sequence':
        case 'all':
          this.particles(child, schema, out, depth, optional || attr(child, 'minOccurs') === '0');
          break;
        case 'choice':
          this.particles(child, schema, out, depth, true);
          break;
        case 'group':
          this.groupRef(child, out, depth, optional);
          break;
        case 'attribute':
          this.attribute(child, schema, out);
          break;
        case 'attributeGroup':
          this.attributeGroupRef(child, out);
          break;
        case 'complexContent': {
          const derivation = firstChild(child, 'extension', XSD_NS) ?? firstChild(child, 'restriction', XSD_NS);
          if (!derivation) break;
          const base = attr(derivation, 'base');
          if (derivation.local === 'extension' && base) {
            const { ns, local } = resolveQName(derivation, base);
            const baseType = this.complexTypes.get(qkey(ns, local));
            if (baseType && depth < 48) this.content(baseType.el, baseType.schema, out, depth + 1, optional);
          }
          this.content(derivation, schema, out, depth + 1, optional);
          break;
        }
        case 'simpleContent': {
          const derivation = firstChild(child, 'extension', XSD_NS) ?? firstChild(child, 'restriction', XSD_NS);
          if (!derivation) break;
          const base = attr(derivation, 'base');
          let valueSchema: FieldSchema = base ? this.typeRef(derivation, base) : { type: 'string' };
          if (valueSchema.ref) {
            // Simple content derived from another complex type: inherit its attributes and value.
            const inherited = this.defs[valueSchema.ref];
            for (const prop of inherited?.properties ?? []) {
              if (prop.xml?.text) valueSchema = prop;
              else out.properties!.push(prop);
            }
          }
          if (derivation.local === 'restriction') {
            const restricted = this.simpleType(derivation, schema);
            if (restricted.enum) valueSchema = { ...valueSchema, enum: restricted.enum, enumDescriptions: restricted.enumDescriptions };
          }
          out.properties!.unshift({ ...valueSchema, name: '_value', title: 'Value', xml: { name: '_value', text: true } });
          this.content(derivation, schema, out, depth + 1, optional);
          break;
        }
      }
    }
  }

  private particles(el: XmlElement, schema: SchemaInfo, out: FieldSchema, depth: number, optional: boolean): void {
    for (const child of el.children) {
      if (child.ns !== XSD_NS) continue;
      if (child.local === 'element') {
        const field = this.element(child, schema, false, depth + 1);
        if (optional) delete field.required;
        out.properties!.push(field);
      } else if (child.local === 'sequence' || child.local === 'all') {
        this.particles(child, schema, out, depth, optional || attr(child, 'minOccurs') === '0');
      } else if (child.local === 'choice') {
        this.particles(child, schema, out, depth, true);
      } else if (child.local === 'group') {
        this.groupRef(child, out, depth, optional);
      }
    }
  }

  private groupRef(el: XmlElement, out: FieldSchema, depth: number, optional: boolean): void {
    const ref = attr(el, 'ref');
    if (!ref || depth > 48) return;
    const { ns, local } = resolveQName(el, ref);
    const group = this.groups.get(qkey(ns, local));
    if (group) this.particles(group.el, group.schema, out, depth + 1, optional || attr(el, 'minOccurs') === '0');
  }

  private attribute(el: XmlElement, schema: SchemaInfo, out: FieldSchema): void {
    const ref = attr(el, 'ref');
    let target = el;
    let targetSchema = schema;
    let ns: string | undefined;
    if (ref) {
      const q = resolveQName(el, ref);
      const found = this.attributes.get(qkey(q.ns, q.local));
      if (!found) {
        out.properties!.push({ type: 'string', name: q.local, xml: { name: q.local, ns: q.ns || undefined, attribute: true } });
        return;
      }
      target = found.el;
      targetSchema = found.schema;
      ns = q.ns || undefined;
    }
    if (attr(el, 'use') === 'prohibited') return;
    const name = attr(target, 'name') ?? 'attribute';
    const typeName = attr(target, 'type');
    const inline = firstChild(target, 'simpleType', XSD_NS);
    const field: FieldSchema = typeName ? this.typeRef(target, typeName) : inline ? this.simpleType(inline, targetSchema) : { type: 'string' };
    field.name = name;
    const qualified = ref ? true : attr(el, 'form') ? attr(el, 'form') === 'qualified' : schema.attributeQualified;
    field.xml = { name, ns: ns ?? (qualified && targetSchema.tns ? targetSchema.tns : undefined), attribute: true };
    const doc = documentation(el) ?? documentation(target);
    if (doc) field.description = doc;
    if (attr(el, 'use') === 'required') field.required = true;
    const def = attr(el, 'default') ?? attr(el, 'fixed');
    if (def !== undefined) field.default = def;
    out.properties!.push(field);
  }

  private attributeGroupRef(el: XmlElement, out: FieldSchema): void {
    const ref = attr(el, 'ref');
    if (!ref) return;
    const { ns, local } = resolveQName(el, ref);
    const group = this.attributeGroups.get(qkey(ns, local));
    if (!group) return;
    for (const child of group.el.children) {
      if (child.ns !== XSD_NS) continue;
      if (child.local === 'attribute') this.attribute(child, group.schema, out);
      else if (child.local === 'attributeGroup') this.attributeGroupRef(child, out);
    }
  }

  simpleType(el: XmlElement, schema: SchemaInfo, depth = 0): FieldSchema {
    const restriction = el.local === 'restriction' ? el : firstChild(el, 'restriction', XSD_NS);
    let out: FieldSchema = { type: 'string' };
    if (restriction) {
      const base = attr(restriction, 'base');
      const inlineBase = firstChild(restriction, 'simpleType', XSD_NS);
      if (base) {
        const { ns, local } = resolveQName(restriction, base);
        if (ns === XSD_NS) out = builtin(local);
        else {
          const named = this.simpleTypes.get(qkey(ns, local));
          if (named && depth < 32) out = this.simpleType(named.el, named.schema, depth + 1);
        }
      } else if (inlineBase && depth < 32) {
        out = this.simpleType(inlineBase, schema, depth + 1);
      }
      out = { ...out };
      const enums = childrenNamed(restriction, 'enumeration', XSD_NS);
      if (enums.length) {
        out.enum = enums.map(e => {
          const value = attr(e, 'value') ?? '';
          return out.type === 'integer' || out.type === 'number' ? Number(value) : value;
        });
        const descriptions: Record<string, string> = {};
        for (const e of enums) {
          const doc = documentation(e);
          if (doc) descriptions[attr(e, 'value') ?? ''] = doc;
        }
        out.enumDescriptions = Object.keys(descriptions).length ? descriptions : undefined;
      }
      const facet = (name: string) => {
        const f = firstChild(restriction, name, XSD_NS);
        return f ? attr(f, 'value') : undefined;
      };
      const num = (v: string | undefined) => (v === undefined || isNaN(Number(v)) ? undefined : Number(v));
      out.pattern = facet('pattern') ?? out.pattern;
      out.minLength = num(facet('minLength') ?? facet('length')) ?? out.minLength;
      out.maxLength = num(facet('maxLength') ?? facet('length')) ?? out.maxLength;
      out.minimum = num(facet('minInclusive')) ?? out.minimum;
      out.maximum = num(facet('maxInclusive')) ?? out.maximum;
    } else if (firstChild(el, 'list', XSD_NS)) {
      out = { type: 'string', format: 'list' };
    } else if (firstChild(el, 'union', XSD_NS)) {
      out = { type: 'string' };
    }
    const doc = el.local === 'simpleType' ? documentation(el) : undefined;
    if (doc) out.description = doc;
    return out;
  }
}

interface WsdlDoc {
  el: XmlElement;
  tns: string;
  url: string;
}

async function collect(rootUrl: string, root: XmlElement, loader: DocumentLoader, warnings: string[]): Promise<{ wsdls: WsdlDoc[]; schemas: SchemaInfo[] }> {
  const wsdls: WsdlDoc[] = [];
  const schemas: SchemaInfo[] = [];
  const seen = new Set<string>();

  const loadXml = async (location: string, base: string): Promise<{ el: XmlElement; url: string } | undefined> => {
    try {
      const doc = await loader.load(location, base);
      if (seen.has(doc.url)) return undefined;
      seen.add(doc.url);
      return { el: parseXml(doc.text), url: doc.url };
    } catch (err) {
      warnings.push('Could not load ' + location + ': ' + (err as Error).message);
      return undefined;
    }
  };

  const addSchema = async (el: XmlElement, url: string, inheritedTns?: string) => {
    const tns = attr(el, 'targetNamespace') ?? inheritedTns ?? '';
    schemas.push({
      el,
      tns,
      elementQualified: attr(el, 'elementFormDefault') === 'qualified',
      attributeQualified: attr(el, 'attributeFormDefault') === 'qualified'
    });
    for (const child of el.children) {
      if (child.ns !== XSD_NS) continue;
      const location = attr(child, 'schemaLocation');
      if (!location || !['import', 'include', 'redefine'].includes(child.local)) continue;
      const loaded = await loadXml(location, url);
      if (loaded && loaded.el.local === 'schema' && loaded.el.ns === XSD_NS) {
        await addSchema(loaded.el, loaded.url, child.local === 'import' ? undefined : tns);
      }
    }
  };

  const addWsdl = async (el: XmlElement, url: string) => {
    wsdls.push({ el, tns: attr(el, 'targetNamespace') ?? '', url });
    for (const types of childrenNamed(el, 'types', WSDL_NS)) {
      for (const schema of childrenNamed(types, 'schema', XSD_NS)) await addSchema(schema, url);
    }
    for (const imp of childrenNamed(el, 'import', WSDL_NS)) {
      const location = attr(imp, 'location');
      if (!location) continue;
      const loaded = await loadXml(location, url);
      if (!loaded) continue;
      if (looksLikeWsdl(loaded.el)) await addWsdl(loaded.el, loaded.url);
      else if (loaded.el.local === 'schema' && loaded.el.ns === XSD_NS) await addSchema(loaded.el, loaded.url);
    }
  };

  seen.add(rootUrl);
  await addWsdl(root, rootUrl);
  return { wsdls, schemas };
}

export async function wsdlToModel(root: XmlElement, url: string, loader: DocumentLoader): Promise<ApiModel> {
  const warnings: string[] = [];
  const { wsdls, schemas } = await collect(url, root, loader, warnings);
  const set = new SchemaSet(warnings);
  schemas.forEach(s => set.add(s));

  const index = (local: string) => {
    const map = new Map<QKey, XmlElement>();
    for (const w of wsdls) {
      for (const el of childrenNamed(w.el, local, WSDL_NS)) {
        const name = attr(el, 'name');
        if (name) map.set(qkey(w.tns, name), el);
      }
    }
    return map;
  };
  const messages = index('message');
  const portTypes = index('portType');
  const bindings = index('binding');

  const lookup = (map: Map<QKey, XmlElement>, context: XmlElement, qname: string | undefined) => {
    if (!qname) return undefined;
    const { ns, local } = resolveQName(context, qname);
    return map.get(qkey(ns, local));
  };

  const operations: Operation[] = [];
  const servers: string[] = [];
  const usedIds = new Set<string>();
  let title = attr(root, 'name') ?? '';

  for (const w of wsdls) {
    for (const service of childrenNamed(w.el, 'service', WSDL_NS)) {
      title ||= attr(service, 'name') ?? '';
      for (const port of childrenNamed(service, 'port', WSDL_NS)) {
        const address = firstChild(port, 'address', SOAP11_BINDING_NS) ?? firstChild(port, 'address', SOAP12_BINDING_NS);
        if (!address) continue; // HTTP or other non-SOAP bindings
        const version: '1.1' | '1.2' = address.ns === SOAP12_BINDING_NS ? '1.2' : '1.1';
        const bindingNs = version === '1.2' ? SOAP12_BINDING_NS : SOAP11_BINDING_NS;
        const location = attr(address, 'location') ?? '';
        if (location && !servers.includes(location)) servers.push(location);
        const binding = lookup(bindings, port, attr(port, 'binding'));
        if (!binding) {
          warnings.push('Binding ' + attr(port, 'binding') + ' of port ' + attr(port, 'name') + ' is not defined');
          continue;
        }
        const portType = lookup(portTypes, binding, attr(binding, 'type'));
        if (!portType) continue;
        const soapBinding = firstChild(binding, 'binding', bindingNs);
        const defaultStyle = (attr(soapBinding ?? binding, 'style') ?? 'document') as 'document' | 'rpc';
        const portName = (attr(service, 'name') ?? 'Service') + ' / ' + (attr(port, 'name') ?? 'Port') + ' (SOAP ' + version + ')';

        for (const bindingOp of childrenNamed(binding, 'operation', WSDL_NS)) {
          const name = attr(bindingOp, 'name') ?? '';
          const abstractOp = childrenNamed(portType, 'operation', WSDL_NS).find(o => attr(o, 'name') === name);
          if (!abstractOp) continue;
          const soapOp = firstChild(bindingOp, 'operation', bindingNs);
          const style = (attr(soapOp ?? bindingOp, 'style') ?? defaultStyle) as 'document' | 'rpc';
          const soap: SoapInfo = { version, action: soapOp ? attr(soapOp, 'soapAction') : undefined, style };

          const messageSchema = (direction: 'input' | 'output'): FieldSchema | undefined => {
            const abstractIo = firstChild(abstractOp, direction, WSDL_NS);
            const bindingIo = firstChild(bindingOp, direction, WSDL_NS);
            if (!abstractIo) return undefined;
            const message = lookup(messages, abstractIo, attr(abstractIo, 'message'));
            if (!message) return undefined;
            const body = bindingIo ? firstChild(bindingIo, 'body', bindingNs) : undefined;
            const partFilter = body && attr(body, 'parts') ? attr(body, 'parts')!.split(/\s+/) : undefined;
            const headerParts = new Set<string>();
            if (bindingIo) {
              for (const header of childrenNamed(bindingIo, 'header', bindingNs)) {
                const headerMessage = lookup(messages, header, attr(header, 'message'));
                const partName = attr(header, 'part');
                if (headerMessage === message && partName) headerParts.add(partName);
                if (direction === 'input' && headerMessage && partName) {
                  const part = childrenNamed(headerMessage, 'part', WSDL_NS).find(p => attr(p, 'name') === partName);
                  const element = part && attr(part, 'element');
                  if (element) {
                    const q = resolveQName(part!, element);
                    (soap.headers ??= []).push(set.globalElement(q.ns, q.local));
                  }
                }
              }
            }
            const parts = childrenNamed(message, 'part', WSDL_NS).filter(p => {
              const partName = attr(p, 'name') ?? '';
              return !headerParts.has(partName) && (!partFilter || partFilter.includes(partName));
            });
            const fields = parts.map(part => {
              const partName = attr(part, 'name') ?? 'part';
              const element = attr(part, 'element');
              if (element) {
                const q = resolveQName(part, element);
                return { ...set.globalElement(q.ns, q.local), required: true };
              }
              const type = attr(part, 'type');
              const field: FieldSchema = type ? set.typeRef(part, type) : { type: 'string' };
              const doc = documentation(part);
              return { ...field, name: partName, required: true, description: doc ?? field.description, xml: { name: partName } };
            });
            if (style === 'rpc') {
              const rpcNs = (body && attr(body, 'namespace')) ?? w.tns;
              soap.rpcNamespace = rpcNs;
              const wrapperName = direction === 'input' ? name : name + 'Response';
              return {
                type: 'object',
                properties: [{ type: 'object', name: wrapperName, required: true, properties: fields, xml: { name: wrapperName, ns: rpcNs || undefined } }]
              };
            }
            return { type: 'object', properties: fields };
          };

          soap.input = messageSchema('input');
          soap.output = messageSchema('output');

          let id = name;
          if (usedIds.has(id)) id = name + ' — ' + (attr(port, 'name') ?? version);
          for (let i = 2; usedIds.has(id); i++) id = name + ' #' + i;
          usedIds.add(id);

          const contentType = version === '1.2' ? 'application/soap+xml' : 'text/xml';
          const op: Operation = {
            id,
            method: 'POST',
            path: name,
            summary: name,
            description: documentation(abstractOp) ?? documentation(bindingOp),
            tag: portName,
            parameters: [],
            body: soap.input ? { contentType, schema: soap.input, required: true } : undefined,
            responses: [{ status: '200', description: 'SOAP response', contentType, schema: soap.output }],
            servers: location ? [location] : undefined,
            soap
          };
          operations.push(op);
        }
      }
    }
  }

  if (!operations.length) {
    warnings.push('No SOAP 1.1 or SOAP 1.2 operations were found in this WSDL.');
  }

  return {
    kind: 'wsdl',
    title: title || 'SOAP service',
    description: documentation(root),
    servers,
    operations,
    defs: set.defs,
    securitySchemes: [],
    warnings,
    source: url
  };
}

