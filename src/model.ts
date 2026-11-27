/**
 * The format-neutral model that both the OpenAPI and the WSDL readers produce.
 * The webview builds its forms from it, so everything in here must survive
 * JSON serialisation: references between schemas go through `ref` and the
 * `defs` table rather than through object identity, which keeps recursive
 * schemas finite.
 */

export type FieldType =
  | 'object'
  | 'array'
  | 'map'
  | 'choice'
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'file'
  | 'any';

export interface XmlInfo {
  /** Local name of the element or attribute. */
  name: string;
  /** Namespace URI, when the element or attribute is qualified. */
  ns?: string;
  attribute?: boolean;
  /** The value is the element's text content (XSD simpleContent). */
  text?: boolean;
  /** Array items sit inside a wrapper element named after the array (OpenAPI `xml.wrapped`). */
  wrapped?: boolean;
  /** Namespace prefix the OpenAPI document asks for. */
  prefix?: string;
}

export interface FieldSchema {
  type: FieldType;
  /** Name of the property, parameter or element this schema describes. */
  name?: string;
  /** Name of a shared definition in `ApiModel.defs`; other members are then ignored. */
  ref?: string;
  title?: string;
  description?: string;
  required?: boolean;
  nullable?: boolean;
  readOnly?: boolean;
  writeOnly?: boolean;
  deprecated?: boolean;
  format?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  default?: unknown;
  example?: unknown;
  enum?: Array<string | number | boolean>;
  /** Description of each enum value, keyed by the value as a string. */
  enumDescriptions?: Record<string, string>;
  /** Object members. */
  properties?: FieldSchema[];
  /** Array items or map values. */
  items?: FieldSchema;
  /** Alternatives of a oneOf / anyOf / xs:choice. */
  variants?: FieldSchema[];
  xml?: XmlInfo;
}

export type ParamLocation = 'path' | 'query' | 'header' | 'cookie';

export interface Parameter {
  in: ParamLocation;
  schema: FieldSchema;
  /** For query arrays: repeat the key (true, the OpenAPI default) or join with commas. */
  explode?: boolean;
}

export interface RequestBody {
  contentType: string;
  /** Other media types the operation accepts, offered as alternatives. */
  alternatives?: string[];
  schema: FieldSchema;
  required?: boolean;
}

export interface ResponseInfo {
  status: string;
  description?: string;
  contentType?: string;
  schema?: FieldSchema;
}

export interface SoapInfo {
  version: '1.1' | '1.2';
  action?: string;
  style: 'document' | 'rpc';
  /** Namespace of the RPC wrapper element. */
  rpcNamespace?: string;
  input?: FieldSchema;
  output?: FieldSchema;
  /** SOAP headers declared in the binding. */
  headers?: FieldSchema[];
}

export interface SecurityScheme {
  id: string;
  kind: 'bearer' | 'basic' | 'apiKey' | 'oauth2' | 'openIdConnect' | 'other';
  description?: string;
  /** For API keys. */
  in?: 'header' | 'query' | 'cookie';
  paramName?: string;
  bearerFormat?: string;
}

export interface Operation {
  id: string;
  method: string;
  path: string;
  summary?: string;
  description?: string;
  tag: string;
  deprecated?: boolean;
  parameters: Parameter[];
  body?: RequestBody;
  responses: ResponseInfo[];
  /** Ids of the security schemes the operation accepts. */
  security?: string[];
  /** Overrides the model's server list (OpenAPI path-level servers, WSDL port address). */
  servers?: string[];
  soap?: SoapInfo;
}

export interface ApiModel {
  kind: 'openapi' | 'wsdl';
  title: string;
  version?: string;
  description?: string;
  /** Base URLs; the first one is the default. */
  servers: string[];
  operations: Operation[];
  defs: Record<string, FieldSchema>;
  securitySchemes: SecurityScheme[];
  /** Problems that did not stop the model from loading, shown to the user. */
  warnings: string[];
  source?: string;
}

/** Follows `ref` links until a concrete schema is reached. */
export function resolveSchema(schema: FieldSchema, defs: Record<string, FieldSchema>): FieldSchema {
  let current = schema;
  const seen = new Set<string>();
  while (current.ref) {
    if (seen.has(current.ref)) {
      return { type: 'any', name: schema.name };
    }
    seen.add(current.ref);
    const target = defs[current.ref];
    if (!target) {
      return { type: 'any', name: schema.name, description: schema.description };
    }
    // Members written next to the reference (name, description, required…)
    // belong to the use site and win over the definition's own.
    const { ref: _ignored, ...local } = current;
    current = { ...target, ...stripUndefined(local), type: target.type, ref: target.ref };
    if (!target.ref) {
      delete current.ref;
    }
  }
  return current;
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) {
      (out as Record<string, unknown>)[key] = item;
    }
  }
  return out;
}
