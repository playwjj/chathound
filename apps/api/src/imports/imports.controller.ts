import { Body, Controller, Get, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { diskStorage } from 'multer';
import { tmpdir } from 'node:os';
import { CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { invalid } from '../common/errors.js';
import { FileStore } from '../common/files.js';
import { CSV_COLUMNS } from './formats.js';
import { IMPORT_FORMATS, ImportsService, type ImportFormat } from './imports.service.js';
import { AccessService } from '../auth/access.service.js';

class ImportDto {
  @ApiProperty({ description: 'Channel the conversations belong to (usually the email channel)' }) @IsString() channelId: string;
  @ApiProperty({ enum: IMPORT_FORMATS }) @IsIn(IMPORT_FORMATS) format: ImportFormat;
  @ApiPropertyOptional({ description: 'MBOX: comma-separated addresses that are yours (replies); the channel address is included' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  ourAddresses?: string;
  @ApiPropertyOptional({ default: 'imported' }) @IsOptional() @IsString() @MaxLength(64) tag?: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() attachments?: boolean;
}
class ListQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

/**
 * History import: upload (multipart field "file") an MBOX (Gmail Takeout,
 * Thunderbird, Apple Mail), a CSV (one row per message) or JSON / NDJSON
 * (one object per conversation). Runs in the background.
 */
@ApiTags('imports')
@Controller('imports')
@RequirePermissions('stores.manage')
export class ImportsController {
  constructor(
    private readonly imports: ImportsService,
    private readonly files: FileStore,
    private readonly access: AccessService,
  ) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() q: ListQuery) {
    const s = this.access.scope(actor, q.storeId);
    return this.imports.list(s.storeId, s.storeIds);
  }

  /** Column and field reference for CSV / JSON. */
  @Get('formats')
  formats() {
    return {
      csv: { columns: CSV_COLUMNS, required: ['conversation_id', 'created_at', 'direction', 'customer_email', 'body'], direction: ['in', 'out'] },
      json: {
        example: {
          conversations: [
            {
              id: 'T-1001',
              subject: 'Where is my order?',
              status: 'resolved',
              tags: ['shipping'],
              customer: { email: 'ann@example.com', name: 'Ann' },
              messages: [
                { id: 'm1', createdAt: '2025-03-01T10:00:00Z', direction: 'in', body: 'Hi, where is #1001?' },
                { id: 'm2', createdAt: '2025-03-01T11:00:00Z', direction: 'out', author: 'Bob', body: 'It shipped yesterday.' },
              ],
            },
          ],
        },
      },
    };
  }

  @Get(':id')
  async get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.importRun(actor, id);
    return this.imports.get(id);
  }

  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['channelId', 'format', 'file'],
      properties: {
        channelId: { type: 'string', description: 'Channel the conversations belong to (usually the email channel)' },
        format: { type: 'string', enum: [...IMPORT_FORMATS] },
        ourAddresses: { type: 'string', description: 'MBOX: comma-separated addresses that are yours (replies); the channel address is included' },
        tag: { type: 'string', default: 'imported' },
        attachments: { type: 'boolean', default: true },
        file: { type: 'string', format: 'binary', description: 'The MBOX / CSV / JSON export file' },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file', { storage: diskStorage({ destination: tmpdir() }), limits: { fileSize: 8 * 1024 * 1024 * 1024 } }))
  async start(@CurrentActor() actor: Actor, @Body() dto: ImportDto, @UploadedFile() file: { originalname: string; path: string } | undefined) {
    if (!file) throw invalid('No file uploaded (multipart field "file")');
    await this.access.channel(actor, dto.channelId);
    const fileKey = await this.files.adopt('imports', file.originalname, file.path);
    return this.imports.start(actor, {
      channelId: dto.channelId,
      format: dto.format,
      filename: file.originalname,
      fileKey,
      ourAddresses: dto.ourAddresses?.split(/[\s,;]+/).filter(Boolean),
      tag: dto.tag,
      attachments: dto.attachments,
    });
  }
}
