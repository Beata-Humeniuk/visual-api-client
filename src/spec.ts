import { DocumentLoader, LoaderOptions, toAbsoluteUrl } from './loader';
import { ApiModel } from './model';
import { looksLikeOpenApi, openApiToModel, parseStructuredText } from './openapi';
import { looksLikeWsdl, wsdlToModel } from './wsdl';
import { parseXml } from './xml';

export async function loadSpec(location: string, text?: string, options: LoaderOptions = {}): Promise<ApiModel> {
  const loader = new DocumentLoader(options);
  const url = toAbsoluteUrl(location || 'file:///untitled');
  if (text !== undefined) {
    loader.seed(url, text);
  }
  const doc = await loader.load(url);
  const source = doc.text.replace(/^﻿/, '');
  const trimmed = source.trimStart();

  if (trimmed.startsWith('<')) {
    const root = parseXml(source);
    if (!looksLikeWsdl(root)) {
      throw new Error('This XML document is not a WSDL 1.1 definition (root element <' + root.name + '>).');
    }
    return wsdlToModel(root, doc.url, loader);
  }

  let parsed: unknown;
  try {
    parsed = parseStructuredText(source);
  } catch (err) {
    throw new Error('The document is neither valid JSON, YAML nor XML: ' + (err as Error).message);
  }
  if (!looksLikeOpenApi(parsed)) {
    throw new Error('The document is not an OpenAPI or Swagger definition: it has no "openapi" or "swagger" field.');
  }
  return openApiToModel(parsed, doc.url, loader);
}
