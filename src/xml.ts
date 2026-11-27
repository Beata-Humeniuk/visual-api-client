/**
 * A small, namespace-aware XML reader and writer. It covers what WSDL, XSD and
 * SOAP messages use — elements, attributes, text, CDATA, comments, processing
 * instructions and the predefined and numeric entities — and refuses DTDs, so
 * no external entity is ever resolved.
 */

export interface XmlAttr {
  name: string;
  local: string;
  prefix: string;
  ns: string;
  value: string;
}

export interface XmlElement {
  name: string;
  local: string;
  prefix: string;
  ns: string;
  attrs: XmlAttr[];
  children: XmlElement[];
  /** Concatenated text directly inside this element. */
  text: string;
  /** Namespace declarations in scope at this element, prefix → URI ('' is the default namespace). */
  nsScope: Record<string, string>;
  parent?: XmlElement;
}

export class XmlError extends Error {}

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
export const XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance';

function decodeEntities(text: string, at: () => number): string {
  if (text.indexOf('&') < 0) {
    return text;
  }
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);?/g, (match, body: string) => {
    if (!match.endsWith(';')) {
      throw new XmlError('Malformed entity reference near position ' + at());
    }
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        throw new XmlError('Invalid character reference &' + body + ';');
      }
    }
    switch (body) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
      default: throw new XmlError('Unknown entity &' + body + ';');
    }
  });
}

const NAME_RE = /[^\s/>]+/y;
const ATTR_RE = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/y;

function splitName(name: string): [string, string] {
  const i = name.indexOf(':');
  return i < 0 ? ['', name] : [name.slice(0, i), name.slice(i + 1)];
}

export function parseXml(source: string): XmlElement {
  let pos = 0;
  const src = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const len = src.length;
  let root: XmlElement | undefined;
  const stack: XmlElement[] = [];
  const at = () => pos;

  const fail = (message: string): never => {
    const line = src.slice(0, pos).split('\n').length;
    throw new XmlError(message + ' (line ' + line + ')');
  };

  while (pos < len) {
    const lt = src.indexOf('<', pos);
    const textEnd = lt < 0 ? len : lt;
    if (textEnd > pos) {
      const raw = src.slice(pos, textEnd);
      if (stack.length) {
        stack[stack.length - 1].text += decodeEntities(raw, at);
      } else if (raw.trim()) {
        fail('Text outside the root element');
      }
      pos = textEnd;
      continue;
    }
    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4);
      if (end < 0) fail('Unterminated comment');
      pos = end + 3;
    } else if (src.startsWith('<![CDATA[', pos)) {
      const end = src.indexOf(']]>', pos + 9);
      if (end < 0) fail('Unterminated CDATA section');
      if (!stack.length) fail('CDATA outside the root element');
      stack[stack.length - 1].text += src.slice(pos + 9, end);
      pos = end + 3;
    } else if (src.startsWith('<?', pos)) {
      const end = src.indexOf('?>', pos + 2);
      if (end < 0) fail('Unterminated processing instruction');
      pos = end + 2;
    } else if (src.startsWith('<!DOCTYPE', pos) || src.startsWith('<!doctype', pos)) {
      fail('Documents with a DTD are not supported');
    } else if (src.startsWith('</', pos)) {
      const end = src.indexOf('>', pos);
      if (end < 0) fail('Unterminated end tag');
      const name = src.slice(pos + 2, end).trim();
      const open = stack.pop();
      if (!open || open.name !== name) {
        fail('Unexpected end tag </' + name + '>' + (open ? ', expected </' + open.name + '>' : ''));
      }
      pos = end + 1;
    } else {
      pos++;
      NAME_RE.lastIndex = pos;
      const nameMatch = NAME_RE.exec(src);
      if (!nameMatch) fail('Malformed start tag');
      const name = nameMatch![0];
      pos += name.length;
      const rawAttrs: Array<[string, string]> = [];
      let selfClosing = false;
      for (;;) {
        while (pos < len && /\s/.test(src[pos])) pos++;
        if (pos >= len) fail('Unterminated start tag <' + name + '>');
        if (src[pos] === '>') { pos++; break; }
        if (src[pos] === '/' && src[pos + 1] === '>') { pos += 2; selfClosing = true; break; }
        ATTR_RE.lastIndex = pos;
        const attrMatch = ATTR_RE.exec(src);
        if (!attrMatch) fail('Malformed attribute in <' + name + '>');
        rawAttrs.push([attrMatch![1], decodeEntities(attrMatch![3] ?? attrMatch![4] ?? '', at)]);
        pos += attrMatch![0].length;
      }

      const parent = stack[stack.length - 1];
      const nsScope: Record<string, string> = parent ? { ...parent.nsScope } : { xml: XML_NS };
      for (const [attrName, value] of rawAttrs) {
        if (attrName === 'xmlns') nsScope[''] = value;
        else if (attrName.startsWith('xmlns:')) nsScope[attrName.slice(6)] = value;
      }
      const [prefix, local] = splitName(name);
      const ns = nsScope[prefix] ?? '';
      if (prefix && nsScope[prefix] === undefined) fail('Undeclared namespace prefix "' + prefix + '"');
      const attrs: XmlAttr[] = rawAttrs
        .filter(([attrName]) => attrName !== 'xmlns' && !attrName.startsWith('xmlns:'))
        .map(([attrName, value]) => {
          const [aPrefix, aLocal] = splitName(attrName);
          return { name: attrName, local: aLocal, prefix: aPrefix, ns: aPrefix ? nsScope[aPrefix] ?? '' : '', value };
        });
      const element: XmlElement = { name, local, prefix, ns, attrs, children: [], text: '', nsScope, parent };
      if (parent) {
        parent.children.push(element);
      } else if (root) {
        fail('More than one root element');
      } else {
        root = element;
      }
      if (!selfClosing) stack.push(element);
    }
  }
  if (stack.length) {
    fail('Missing end tag for <' + stack[stack.length - 1].name + '>');
  }
  if (!root) {
    throw new XmlError('The document has no root element');
  }
  return root;
}

export function attr(el: XmlElement, local: string, ns = ''): string | undefined {
  const found = el.attrs.find(a => a.local === local && a.ns === ns);
  return found?.value;
}

export function childrenNamed(el: XmlElement, local: string, ns?: string): XmlElement[] {
  return el.children.filter(c => c.local === local && (ns === undefined || c.ns === ns));
}

export function firstChild(el: XmlElement, local: string, ns?: string): XmlElement | undefined {
  return el.children.find(c => c.local === local && (ns === undefined || c.ns === ns));
}

/** Resolves a QName attribute value such as `tns:Order` against the element's namespace scope. */
export function resolveQName(el: XmlElement, qname: string): { ns: string; local: string } {
  const [prefix, local] = splitName(qname.trim());
  return { ns: el.nsScope[prefix] ?? '', local };
}

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

// ---------------------------------------------------------------------------
// Writer

export interface XmlOutNode {
  local: string;
  ns?: string;
  attrs?: Array<{ local: string; ns?: string; value: string }>;
  children?: XmlOutNode[];
  text?: string;
  /** Pre-serialised XML inserted verbatim (a SAML assertion, for example). */
  raw?: string;
}

/** Serialises a tree, assigning namespace prefixes as it goes. */
export class XmlWriter {
  private readonly prefixes = new Map<string, string>();
  private counter = 0;

  constructor(preferred: Record<string, string> = {}) {
    for (const [prefix, uri] of Object.entries(preferred)) {
      this.prefixes.set(uri, prefix);
    }
  }

  write(node: XmlOutNode, indent = '  '): string {
    const declared = new Set<string>();
    return this.element(node, 0, indent, declared, true);
  }

  private prefixFor(ns: string): string {
    let prefix = this.prefixes.get(ns);
    if (prefix === undefined) {
      prefix = 'ns' + ++this.counter;
      this.prefixes.set(ns, prefix);
    }
    return prefix;
  }

  private element(node: XmlOutNode, depth: number, indent: string, inScope: Set<string>, isRoot: boolean): string {
    const pad = indent ? '\n' + indent.repeat(depth) : '';
    const scope = new Set(inScope);
    const decls: string[] = [];
    const qualify = (ns: string | undefined, local: string): string => {
      if (!ns) return local;
      const prefix = this.prefixFor(ns);
      if (!scope.has(ns)) {
        scope.add(ns);
        decls.push(' xmlns:' + prefix + '="' + escapeXml(ns) + '"');
      }
      return prefix + ':' + local;
    };
    const tag = qualify(node.ns, node.local);
    const attrs = (node.attrs ?? []).map(a => ' ' + qualify(a.ns, a.local) + '="' + escapeXml(a.value) + '"').join('');
    const open = '<' + tag + decls.join('') + attrs;
    const lead = isRoot ? '' : pad;
    if (node.raw !== undefined) {
      return lead + open + '>' + node.raw + '</' + tag + '>';
    }
    const kids = node.children ?? [];
    if (!kids.length) {
      if (node.text === undefined || node.text === '') return lead + open + '/>';
      return lead + open + '>' + escapeXml(node.text) + '</' + tag + '>';
    }
    const inner = kids.map(k => this.element(k, depth + 1, indent, scope, false)).join('');
    const text = node.text ? escapeXml(node.text) : '';
    return lead + open + '>' + text + inner + pad + '</' + tag + '>';
  }
}

/** Pretty-prints an XML string for display; returns the input unchanged if it is not well-formed. */
export function prettyXml(source: string): string {
  let root: XmlElement;
  try {
    root = parseXml(source);
  } catch {
    return source;
  }
  const out: string[] = [];
  const declared = (el: XmlElement): string => {
    const parentScope = el.parent?.nsScope ?? { xml: XML_NS };
    return Object.entries(el.nsScope)
      .filter(([prefix, uri]) => parentScope[prefix] !== uri)
      .map(([prefix, uri]) => ' ' + (prefix ? 'xmlns:' + prefix : 'xmlns') + '="' + escapeXml(uri) + '"')
      .join('');
  };
  const walk = (el: XmlElement, depth: number) => {
    const pad = '  '.repeat(depth);
    const attrs = el.attrs.map(a => ' ' + a.name + '="' + escapeXml(a.value) + '"').join('');
    const open = '<' + el.name + declared(el) + attrs;
    const text = el.text.trim();
    if (!el.children.length) {
      out.push(pad + open + (text ? '>' + escapeXml(text) + '</' + el.name + '>' : '/>'));
      return;
    }
    out.push(pad + open + '>' + (text ? escapeXml(text) : ''));
    el.children.forEach(c => walk(c, depth + 1));
    out.push(pad + '</' + el.name + '>');
  };
  walk(root, 0);
  return out.join('\n');
}
