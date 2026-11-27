import * as http from 'http';
import * as https from 'https';
import * as zlib from 'zlib';

export interface HttpRequest {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body?: Buffer | string;
  timeoutMs?: number;
  followRedirects?: boolean;
  /** Accept certificates that do not chain to a trusted root (self-signed test servers). */
  allowInsecureTls?: boolean;
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  body: Buffer;
  /** URL of the final response, after any redirects. */
  url: string;
  timeMs: number;
}

const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 50 * 1024 * 1024;

export function headerValue(headers: Array<[string, string]>, name: string): string | undefined {
  const lower = name.toLowerCase();
  return headers.find(([key]) => key.toLowerCase() === lower)?.[1];
}

export async function sendHttp(request: HttpRequest): Promise<HttpResponse> {
  const started = Date.now();
  let current = request;
  for (let hop = 0; ; hop++) {
    const response = await sendOnce(current);
    const location = headerValue(response.headers, 'location');
    if (!request.followRedirects || !location || ![301, 302, 303, 307, 308].includes(response.status)) {
      return { ...response, timeMs: Date.now() - started };
    }
    if (hop >= MAX_REDIRECTS) {
      throw new Error('Too many redirects (more than ' + MAX_REDIRECTS + ')');
    }
    const next = new URL(location, current.url);
    const sameOrigin = next.origin === new URL(current.url).origin;
    const keepBody = response.status === 307 || response.status === 308;
    current = {
      ...current,
      url: next.toString(),
      method: keepBody ? current.method : current.method === 'HEAD' ? 'HEAD' : 'GET',
      body: keepBody ? current.body : undefined,
      // Credentials are not forwarded to another origin.
      headers: current.headers.filter(([key]) => {
        const lower = key.toLowerCase();
        if (!keepBody && (lower === 'content-type' || lower === 'content-length')) return false;
        return sameOrigin || (lower !== 'authorization' && lower !== 'cookie');
      })
    };
  }
}

function sendOnce(request: HttpRequest): Promise<Omit<HttpResponse, 'timeMs'>> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      reject(new Error('Invalid URL: ' + request.url));
      return;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      reject(new Error('Only http and https URLs can be called, not ' + url.protocol));
      return;
    }
    const transport = url.protocol === 'https:' ? https : http;
    const headers: Record<string, string | string[]> = {};
    for (const [key, value] of request.headers) {
      const existing = headers[key];
      headers[key] = existing === undefined ? value : ([] as string[]).concat(existing, value);
    }
    const body = request.body === undefined ? undefined : Buffer.isBuffer(request.body) ? request.body : Buffer.from(request.body, 'utf8');
    if (body && !Object.keys(headers).some(k => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = String(body.length);
    }
    const options: https.RequestOptions = {
      method: request.method,
      headers,
      timeout: request.timeoutMs ?? 30000,
      signal: request.signal
    };
    if (url.protocol === 'https:' && request.allowInsecureTls) {
      options.rejectUnauthorized = false;
    }
    const req = transport.request(url, options, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          req.destroy(new Error('The response is larger than 50 MB and was not read completely'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        const responseHeaders: Array<[string, string]> = [];
        const raw = res.rawHeaders;
        for (let i = 0; i + 1 < raw.length; i += 2) {
          responseHeaders.push([raw[i], raw[i + 1]]);
        }
        let payload: Buffer = Buffer.concat(chunks);
        try {
          payload = decompress(payload, headerValue(responseHeaders, 'content-encoding'));
        } catch {
          // Leave the body as received; the raw view still shows it.
        }
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          headers: responseHeaders,
          body: payload,
          url: url.toString()
        });
      });
    });
    req.on('timeout', () => req.destroy(new Error('No response within ' + Math.round((request.timeoutMs ?? 30000) / 1000) + ' s')));
    req.on('error', err => reject(err.name === 'AbortError' ? new Error('Request cancelled') : err));
    if (body) {
      req.write(body);
    }
    req.end();
  });
}

function decompress(body: Buffer, encoding: string | undefined): Buffer {
  switch ((encoding ?? '').trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return zlib.gunzipSync(body);
    case 'deflate':
      return zlib.inflateSync(body);
    case 'br':
      return zlib.brotliDecompressSync(body);
    default:
      return body;
  }
}

/** Decodes a response body using the charset from its Content-Type, falling back to UTF-8. */
export function decodeBody(body: Buffer, contentType: string | undefined): string {
  const charset = /charset=["']?([^;"'\s]+)/i.exec(contentType ?? '')?.[1]?.toLowerCase();
  try {
    return new TextDecoder(charset && charset !== 'utf8' ? charset : 'utf-8').decode(body);
  } catch {
    return body.toString('utf8');
  }
}
