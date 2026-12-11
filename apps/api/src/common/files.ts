import { Inject, Injectable } from '@nestjs/common';
import { copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { newId } from './ids.js';

/** Stored files (attachments) under FILES_DIR, addressed by a relative key. */
@Injectable()
export class FileStore {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  path(key: string): string {
    const base = resolve(this.cfg.filesDir);
    const full = resolve(base, key);
    if (!full.startsWith(base + '/')) throw new Error('Invalid file key');
    return full;
  }

  async save(prefix: string, name: string, content: Buffer | string): Promise<string> {
    const now = new Date();
    const safe = name.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80) || 'file';
    const key = `${prefix}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${newId()}-${safe}`;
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
    return readFile(this.path(key));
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
