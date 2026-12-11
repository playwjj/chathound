import { createHash, createHmac } from 'node:crypto';
import { external } from './http.js';

export interface S3Config {
  /** https://s3.eu-central-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com, https://oss-cn-hangzhou.aliyuncs.com, http://minio:9000 */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Path-style URLs (endpoint/bucket/key): MinIO and most self-hosted stores. Virtual-hosted otherwise. */
  forcePathStyle: boolean;
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();

/** RFC 3986 encoding of one path segment, as SigV4 expects. */
function encodeSegment(s: string) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Minimal S3 client (PUT, GET, DELETE object) with AWS Signature Version 4.
 * Enough for attachments; no SDK, so the image stays small.
 */
export class S3Client {
  constructor(private readonly cfg: S3Config) {}

  private url(key: string): URL {
    const base = new URL(this.cfg.endpoint);
    const path = key.split('/').map(encodeSegment).join('/');
    if (this.cfg.forcePathStyle) return new URL(`${base.origin}/${encodeSegment(this.cfg.bucket)}/${path}`);
    return new URL(`${base.protocol}//${this.cfg.bucket}.${base.host}/${path}`);
  }

  /** Signed request headers for method + URL + body (exported for tests). */
  sign(method: string, url: URL, body: Buffer | null, now = new Date(), extra: Record<string, string> = {}): Record<string, string> {
    const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const date = amzDate.slice(0, 8);
    const payloadHash = sha256(body ?? '');
    const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, ...extra };
    const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
    const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join('');
    const signedHeaders = names.join(';');
    const canonicalRequest = [method, url.pathname, url.search.slice(1), canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${date}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
    const kSigning = hmac(hmac(hmac(hmac(`AWS4${this.cfg.secretAccessKey}`, date), this.cfg.region), 's3'), 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
    const { host: _host, ...rest } = headers;
    return { ...rest, authorization: `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
  }

  private async send(method: 'PUT' | 'GET' | 'DELETE', key: string, body?: Buffer, contentType?: string): Promise<Response> {
    const url = this.url(key);
    const headers = this.sign(method, url, body ?? null, new Date(), contentType ? { 'content-type': contentType } : {});
    const res = await external.fetch(url.toString(), { method, headers, body, signal: AbortSignal.timeout(60_000) });
    if (!res.ok && !(method === 'DELETE' && res.status === 404)) {
      const text = (await res.text().catch(() => '')).slice(0, 300);
      const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
      throw new Error(`Object storage ${method} failed: HTTP ${res.status}${code ? ` ${code}` : ''}`);
    }
    return res;
  }

  async put(key: string, body: Buffer, contentType = 'application/octet-stream') {
    await this.send('PUT', key, body, contentType);
  }

  async get(key: string): Promise<Buffer> {
    return Buffer.from(await (await this.send('GET', key)).arrayBuffer());
  }

  async delete(key: string) {
    await this.send('DELETE', key);
  }
}
