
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
  name: string;
  ns?: string;
  attribute?: boolean;
  text?: boolean;
  wrapped?: boolean;
  prefix?: string;
}

export interface FieldSchema {
  type: FieldType;
  name?: string;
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
  enumDescriptions?: Record<string, string>;
  properties?: FieldSchema[];
  items?: FieldSchema;
  variants?: FieldSchema[];
  xml?: XmlInfo;
}

export type ParamLocation = 'path' | 'query' | 'header' | 'cookie';

export interface Parameter {
  in: ParamLocation;
  schema: FieldSchema;
  explode?: boolean;
}

export interface RequestBody {
  contentType: string;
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
  rpcNamespace?: string;
  input?: FieldSchema;
  output?: FieldSchema;
  headers?: FieldSchema[];
}

export interface SecurityScheme {
  id: string;
  kind: 'bearer' | 'basic' | 'apiKey' | 'oauth2' | 'openIdConnect' | 'other';
  description?: string;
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
  security?: string[];
  servers?: string[];
  soap?: SoapInfo;
}

export interface ApiModel {
  kind: 'openapi' | 'wsdl';
  title: string;
  version?: string;
  description?: string;
  servers: string[];
  operations: Operation[];
  defs: Record<string, FieldSchema>;
  securitySchemes: SecurityScheme[];
  warnings: string[];
  source?: string;
}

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
