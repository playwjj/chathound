import { Inject, Injectable } from '@nestjs/common';
import { copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { newId } from './ids.js';
import { S3Client } from './s3.js';

/**
 * Stored files, addressed by a key kept in the database. Attachments go to
 * S3-compatible object storage when configured (keys "s3:<key>"), otherwise
 * to FILES_DIR. Old local keys keep working after switching storage on, so no
 * migration is needed. Import uploads always stay local (temporary).
 */
@Injectable()
export class FileStore {
  private readonly s3: S3Client | null;

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {
    this.s3 = cfg.s3 ? new S3Client(cfg.s3) : null;
  }

  get backend(): 'local' | 's3' {
    return this.s3 ? 's3' : 'local';
  }

  path(key: string): string {
    const base = resolve(this.cfg.filesDir);
    const full = resolve(base, key);
    if (!full.startsWith(base + '/')) throw new Error('Invalid file key');
    return full;
  }

  async save(prefix: string, name: string, content: Buffer | string, contentType?: string): Promise<string> {
    const now = new Date();
    const safe = name.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80) || 'file';
    const key = `${prefix}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${newId()}-${safe}`;
    if (this.s3 && prefix !== 'imports') {
      await this.s3.put(key, Buffer.isBuffer(content) ? content : Buffer.from(content), contentType);
      return `s3:${key}`;
    }
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, content);
    return key;
  }

  /** Move an uploaded temp file into the store (copy when on another device). */
  async adopt(prefix: string, name: string, tmpPath: string): Promise<string> {
    const now = new Date();
    const safe = name.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80) || 'file';
    const key = `${prefix}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${newId()}-${safe}`;
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    try {
      await rename(tmpPath, p);
    } catch {
      await copyFile(tmpPath, p);
      await unlink(tmpPath).catch(() => {});
    }
    return key;
  }

  read(key: string): Promise<Buffer> {
    if (key.startsWith('s3:')) {
      if (!this.s3) throw new Error('This file is in object storage, but S3 is not configured');
      return this.s3.get(key.slice(3));
    }
    return readFile(this.path(key));
  }

  /** Delete a stored file; a missing file is not an error. */
  async remove(key: string): Promise<void> {
    if (key.startsWith('s3:')) {
      if (this.s3) await this.s3.delete(key.slice(3));
      return;
    }
    await unlink(this.path(key)).catch(() => {});
  }
}

/** Attachment types we accept; anything else is refused (executables, scripts, HTML). */
export const ALLOWED_ATTACHMENT_TYPES = [
  /^image\/(png|jpeg|gif|webp|heic|heif)$/,
  /^application\/pdf$/,
  /^text\/(plain|csv)$/,
  /^application\/(zip|x-zip-compressed)$/,
  /^application\/vnd\.openxmlformats-officedocument\./,
  /^application\/(msword|vnd\.ms-excel)$/,
  /^video\/(mp4|quicktime)$/,
];

export function attachmentTypeAllowed(contentType: string): boolean {
  const ct = contentType.toLowerCase().split(';')[0]!.trim();
  return ALLOWED_ATTACHMENT_TYPES.some((r) => r.test(ct));
}
