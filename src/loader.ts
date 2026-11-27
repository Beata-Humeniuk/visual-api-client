import * as fs from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { decodeBody, headerValue, sendHttp } from './http';

export interface LoadedDocument {
  /** Absolute URL of the document (http, https or file). */
  url: string;
  text: string;
}

export interface LoaderOptions {
  /** Headers sent when fetching over HTTP, for specs behind authentication. */
  headers?: Array<[string, string]>;
  allowInsecureTls?: boolean;
  timeoutMs?: number;
}

/** Turns what the user typed — a URL or a file path — into an absolute URL. */
export function toAbsoluteUrl(location: string, base?: string): string {
  const trimmed = location.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^file:/i.test(trimmed)) {
    return new URL(trimmed).toString();
  }
  if (base) {
    return new URL(trimmed, base).toString();
  }
  return pathToFileURL(trimmed).toString();
}

/** Fetches documents once per URL, so shared imports are read a single time. */
export class DocumentLoader {
  private readonly cache = new Map<string, Promise<LoadedDocument>>();

  constructor(private readonly options: LoaderOptions = {}) {}

  load(location: string, base?: string): Promise<LoadedDocument> {
    const url = toAbsoluteUrl(location, base).replace(/#.*$/, '');
    let pending = this.cache.get(url);
    if (!pending) {
      pending = this.fetch(url);
      this.cache.set(url, pending);
    }
    return pending;
  }

  /** Registers text the user supplied directly (pasted or read from an editor). */
  seed(url: string, text: string): void {
    this.cache.set(url, Promise.resolve({ url, text }));
  }

  private async fetch(url: string): Promise<LoadedDocument> {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') {
      const text = await fs.promises.readFile(fileURLToPath(parsed), 'utf8');
      return { url, text };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Unsupported location: ' + url);
    }
    const response = await sendHttp({
      method: 'GET',
      url,
      headers: [['Accept', 'application/json, application/yaml, application/xml, text/xml, */*'], ...(this.options.headers ?? [])],
      followRedirects: true,
      allowInsecureTls: this.options.allowInsecureTls,
      timeoutMs: this.options.timeoutMs ?? 30000
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error('Could not load ' + url + ': HTTP ' + response.status + ' ' + response.statusText);
    }
    return { url: response.url, text: decodeBody(response.body, headerValue(response.headers, 'content-type')) };
  }
}
