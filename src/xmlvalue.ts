import { FieldSchema, resolveSchema } from './model';
import { XSI_NS, XmlElement, XmlOutNode, attr } from './xml';

type Defs = Record<string, FieldSchema>;

function elementName(field: FieldSchema, defs: Defs, fallback = 'item'): { local: string; ns?: string } {
  const resolved = resolveSchema(field, defs);
  const local = field.xml?.name || field.name || resolved.xml?.name || field.ref || fallback;
  return { local, ns: field.xml?.ns ?? (field.xml ? undefined : resolved.xml?.ns) };
}

function primitiveText(value: unknown): string {
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

/** Serialises a form value as XML elements, following the schema's element and attribute names. */
export function valueToXml(value: unknown, field: FieldSchema, defs: Defs): XmlOutNode[] {
  if (value === undefined) return [];
  const resolved = resolveSchema(field, defs);
  const { local, ns } = elementName(field, defs);

  if (resolved.type === 'array') {
    const items = Array.isArray(value) ? value : [value];
    const itemField: FieldSchema = { ...(resolved.items ?? { type: 'any' }) };
    if (!field.xml?.wrapped && !resolved.xml?.wrapped) {
      // Unwrapped: each item is an element named after the array field.
      itemField.name = local;
      itemField.xml = { ...(itemField.xml ?? {}), name: local, ns };
      return items.flatMap(item => valueToXml(item, itemField, defs));
    }
    return [{ local, ns, children: items.flatMap(item => valueToXml(item, itemField, defs)) }];
  }

  if (value === null) {
    return [{ local, ns, attrs: [{ local: 'nil', ns: XSI_NS, value: 'true' }] }];
  }

  if (resolved.type === 'choice') {
    const variant = pickVariant(value, resolved, defs);
    return valueToXml(value, { ...variant, name: field.name ?? variant.name, xml: field.xml ?? variant.xml }, defs);
  }

  if (typeof value === 'object' && !Array.isArray(value)) {
    const node: XmlOutNode = { local, ns, attrs: [], children: [] };
    const record = value as Record<string, unknown>;
    const props = resolved.type === 'object' ? resolved.properties ?? [] : [];
    const known = new Set<string>();
    for (const prop of props) {
      const key = prop.name ?? '';
      known.add(key);
      const item = record[key];
      if (item === undefined) continue;
      if (prop.xml?.attribute) {
        node.attrs!.push({ local: prop.xml.name || key, ns: prop.xml.ns, value: primitiveText(item) });
      } else if (prop.xml?.text) {
        node.text = primitiveText(item);
      } else {
        node.children!.push(...valueToXml(item, prop, defs));
      }
    }
    for (const [key, item] of Object.entries(record)) {
      if (known.has(key) || item === undefined) continue;
      if (key.startsWith('@')) node.attrs!.push({ local: key.slice(1), value: primitiveText(item) });
      else if (key === '#text') node.text = primitiveText(item);
      else node.children!.push(...valueToXml(item, { type: resolved.type === 'map' ? resolved.items?.type ?? 'any' : 'any', ...(resolved.type === 'map' ? resolved.items : {}), name: key, xml: { name: key, ns } }, defs));
    }
    return [node];
  }

  return [{ local, ns, text: primitiveText(value) }];
}

function pickVariant(value: unknown, choice: FieldSchema, defs: Defs): FieldSchema {
  const variants = choice.variants ?? [];
  const keys = value && typeof value === 'object' ? Object.keys(value) : [];
  let best = variants[0] ?? { type: 'any' };
  let bestScore = -1;
  for (const variant of variants) {
    const resolved = resolveSchema(variant, defs);
    let score = 0;
    if (resolved.type === 'object' && keys.length) {
      const names = new Set((resolved.properties ?? []).map(p => p.name));
      score = keys.filter(k => names.has(k)).length;
    } else if (typeof value !== 'object' && resolved.type !== 'object') {
      score = 1;
    }
    if (score > bestScore) {
      best = variant;
      bestScore = score;
    }
  }
  return best;
}

function convertText(text: string, field: FieldSchema | undefined): unknown {
  if (!field) return text;
  switch (field.type) {
    case 'integer':
    case 'number': {
      const n = Number(text.trim());
      return text.trim() !== '' && !isNaN(n) ? n : text;
    }
    case 'boolean': {
      const t = text.trim();
      return t === 'true' || t === '1' ? true : t === 'false' || t === '0' ? false : text;
    }
    default:
      return text;
  }
}

function isNil(el: XmlElement): boolean {
  return attr(el, 'nil', XSI_NS) === 'true';
}

/**
 * Reads XML elements back into a value shaped like the schema: repeated
 * elements become arrays when the schema says so, attributes and text content
 * land on their named properties, and numbers and booleans are converted.
 * Elements the schema does not know are kept under their own names.
 */
export function xmlToValue(el: XmlElement, field: FieldSchema | undefined, defs: Defs): unknown {
  const resolved = field ? resolveSchema(field, defs) : undefined;
  if (isNil(el)) return null;
  if (resolved?.type === 'choice') {
    const names = new Set(el.children.map(c => c.local));
    const variant = (resolved.variants ?? []).find(v => {
      const r = resolveSchema(v, defs);
      return r.type === 'object' && (r.properties ?? []).some(p => names.has(p.xml?.name || p.name || ''));
    }) ?? resolved.variants?.[0];
    return xmlToValue(el, variant, defs);
  }
  const objectLike = resolved?.type === 'object' || resolved?.type === 'map';
  if (!objectLike && (!resolved || resolved.type === 'any')) {
    return genericXmlValue(el);
  }
  if (!objectLike) {
    return convertText(el.text, resolved);
  }
  return elementsToObject(el, resolved!, defs);
}

/** Reads an element's children and attributes into an object described by `schema`. */
export function elementsToObject(el: XmlElement, schema: FieldSchema, defs: Defs): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const props = schema.type === 'object' ? schema.properties ?? [] : [];
  const byElement = new Map<string, FieldSchema>();
  for (const prop of props) {
    if (prop.xml?.attribute) {
      const value = el.attrs.find(a => a.local === (prop.xml!.name || prop.name));
      if (value) out[prop.name ?? ''] = convertText(value.value, resolveSchema(prop, defs));
    } else if (prop.xml?.text) {
      if (el.text.trim() !== '') out[prop.name ?? ''] = convertText(el.text.trim(), resolveSchema(prop, defs));
    } else {
      byElement.set(elementName(prop, defs).local, prop);
    }
  }
  for (const child of el.children) {
    const prop = byElement.get(child.local);
    if (!prop) {
      const itemSchema = schema.type === 'map' ? schema.items : undefined;
      addValue(out, child.local, xmlToValue(child, itemSchema, defs), false);
      continue;
    }
    const resolved = resolveSchema(prop, defs);
    if (resolved.type === 'array') {
      const wrapped = prop.xml?.wrapped || resolved.xml?.wrapped;
      const items = wrapped ? child.children.map(c => xmlToValue(c, resolved.items, defs)) : [xmlToValue(child, resolved.items, defs)];
      const key = prop.name ?? child.local;
      out[key] = [...((out[key] as unknown[]) ?? []), ...items];
    } else {
      addValue(out, prop.name ?? child.local, xmlToValue(child, prop, defs), false);
    }
  }
  if (!props.length && !el.children.length && el.text.trim()) {
    out['#text'] = el.text.trim();
  }
  return out;
}

function addValue(out: Record<string, unknown>, key: string, value: unknown, forceArray: boolean): void {
  if (key in out) {
    const existing = out[key];
    out[key] = Array.isArray(existing) && !forceArray ? [...existing, value] : [existing, value];
  } else {
    out[key] = forceArray ? [value] : value;
  }
}

/** Schema-less conversion: text-only elements become strings, repeated names arrays, attributes `@name`. */
export function genericXmlValue(el: XmlElement): unknown {
  if (isNil(el)) return null;
  const attrs = el.attrs.filter(a => a.ns !== XSI_NS);
  if (!el.children.length && !attrs.length) {
    return el.text.trim();
  }
  const out: Record<string, unknown> = {};
  for (const a of attrs) out['@' + a.local] = a.value;
  for (const child of el.children) addValue(out, child.local, genericXmlValue(child), false);
  if (el.text.trim()) out['#text'] = el.text.trim();
  return out;
}
