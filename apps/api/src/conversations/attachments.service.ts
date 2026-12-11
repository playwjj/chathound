import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import { invalid, notFound } from '../common/errors.js';
import { attachmentTypeAllowed, FileStore } from '../common/files.js';
import { newId } from '../common/ids.js';

@Injectable()
export class AttachmentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly files: FileStore,
  ) {}

  /** Store a file; it is linked to a message when the message is sent. */
  async create(storeId: string, file: { filename: string; contentType: string; content: Buffer }, opts: { trusted?: boolean; uploadedBy?: string; maxBytes?: number; types?: RegExp } = {}) {
    if (opts.maxBytes && file.content.length > opts.maxBytes) throw invalid(`File is larger than ${Math.round(opts.maxBytes / 1048576)} MB`);
    if (opts.types && !opts.types.test(file.contentType.toLowerCase().split(';')[0]!.trim())) throw invalid(`File type ${file.contentType} is not allowed here`);
    if (file.content.length > this.cfg.maxAttachmentBytes) throw invalid(`Attachment is larger than ${Math.round(this.cfg.maxAttachmentBytes / 1048576)} MB`);
    // Inbound email may carry anything; it is stored but served as a download only.
    if (!opts.trusted && !attachmentTypeAllowed(file.contentType)) throw invalid(`File type ${file.contentType} is not allowed`);
    const id = newId();
    const key = await this.files.save(`attachments/${storeId}`, file.filename, file.content, file.contentType);
    await this.db
      .insertInto('attachments')
      .values({
        id,
        message_id: null,
        store_id: storeId,
        filename: file.filename.slice(0, 255) || 'file',
        content_type: file.contentType.slice(0, 128) || 'application/octet-stream',
        size: file.content.length,
        file_key: key,
        uploaded_by: opts.uploadedBy ?? null,
        created_at: new Date(),
      })
      .execute();
    return { id, filename: file.filename, contentType: file.contentType, size: file.content.length, url: `/v1/attachments/${id}` };
  }

  async get(id: string) {
    const a = await this.db
      .selectFrom('attachments')
      .leftJoin('messages', 'messages.id', 'attachments.message_id')
      .select(['attachments.id', 'attachments.filename', 'attachments.content_type', 'attachments.size', 'attachments.file_key', 'attachments.store_id', 'messages.conversation_id', 'messages.kind'])
      .where('attachments.id', '=', id)
      .executeTakeFirst();
    if (!a) throw notFound('Attachment');
    return a;
  }

  read(key: string) {
    return this.files.read(key);
  }
}
