import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDate, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { can, CurrentActor, type Actor } from '../auth/actor.js';
import { RequirePermissions } from '../auth/decorators.js';
import { ApiError, invalid } from '../common/errors.js';
import { PageQuery } from '../common/pagination.js';
import { AttachmentsService } from './attachments.service.js';
import { ConversationsService, PRIORITIES, STATUSES, type ConversationStatus } from './conversations.service.js';
import { MacrosService } from './macros.service.js';

class ListConversationsQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: string;
  @ApiPropertyOptional({ description: 'me, unassigned, or a user id' }) @IsOptional() @IsString() assignee?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() channelId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() customerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tag?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() needsHuman?: boolean;
  @ApiPropertyOptional({ description: "'me' or a user id: conversations with a note mentioning them" }) @IsOptional() @IsString() mentioned?: string;
  @ApiPropertyOptional({ description: 'Search text, customer email, or #number' }) @IsOptional() @IsString() @MaxLength(200) q?: string;
}

class CountsQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

class UpdateConversationDto {
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: ConversationStatus;
  @ApiPropertyOptional({ enum: PRIORITIES }) @IsOptional() @IsIn(PRIORITIES) priority?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() assigneeId?: string | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() snoozedUntil?: Date;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) tags?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() needsHuman?: boolean;
}

class ReplyDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100_000) text: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) attachmentIds?: string[];
  @ApiPropertyOptional({ enum: STATUSES, description: 'Status after sending (default: pending)' }) @IsOptional() @IsIn(STATUSES) status?: ConversationStatus;
  @ApiPropertyOptional({ description: 'What the agent wrote, when `text` is its translation into the customer\'s language' }) @IsOptional() @IsString() @MaxLength(100_000) originalText?: string;
}

class NoteDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(20_000) text: string;
  @ApiPropertyOptional({ type: [String], description: 'User ids to @mention' }) @IsOptional() @IsArray() @IsString({ each: true }) mentions?: string[];
}

class MergeDto {
  @ApiProperty({ description: 'Conversation merged into this one (and deleted)' }) @IsString() sourceId: string;
}

class BulkDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) ids: string[];
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: ConversationStatus;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() assigneeId?: string | null;
  @ApiPropertyOptional({ enum: PRIORITIES }) @IsOptional() @IsIn(PRIORITIES) priority?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) addTags?: string[];
}

class MacroRenderDto {
  @ApiProperty() @IsString() macroId: string;
}

@ApiTags('conversations')
@Controller('conversations')
export class ConversationsController {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly macros: MacrosService,
  ) {}

  @Get()
  @RequirePermissions('inbox.read')
  list(@CurrentActor() actor: Actor, @Query() q: ListConversationsQuery) {
    return this.conversations.list(actor, q);
  }

  @Get('tags')
  @RequirePermissions('inbox.read')
  tags(@Query() q: CountsQuery) {
    return this.conversations.topTags(q.storeId);
  }

  @Get('counts')
  @RequirePermissions('inbox.read')
  counts(@CurrentActor() actor: Actor, @Query() q: CountsQuery) {
    return this.conversations.counts(actor, q.storeId);
  }

  /** Change many conversations at once (status, assignee, priority, tags). */
  @Post('bulk')
  @HttpCode(200)
  @RequirePermissions('inbox.manage')
  bulk(@CurrentActor() actor: Actor, @Body() dto: BulkDto) {
    return this.conversations.bulk(actor, dto.ids, dto);
  }

  @Get(':id')
  @RequirePermissions('inbox.read')
  get(@Param('id') id: string) {
    return this.conversations.get(id);
  }

  @Get(':id/messages')
  @RequirePermissions('inbox.read')
  messages(@Param('id') id: string) {
    return this.conversations.messages(id);
  }

  @Patch(':id')
  @RequirePermissions('inbox.manage')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateConversationDto) {
    return this.conversations.update(actor, id, dto);
  }

  @Post(':id/reply')
  @RequirePermissions('inbox.reply')
  reply(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: ReplyDto) {
    if (dto.status && dto.status !== 'pending' && !can(actor, 'inbox.manage')) {
      throw new ApiError(403, 'forbidden', 'Missing permission', { missing: ['inbox.manage'] });
    }
    return this.conversations.reply(actor, id, dto);
  }

  @Post(':id/notes')
  @RequirePermissions('inbox.reply')
  note(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: NoteDto) {
    return this.conversations.note(actor, id, dto);
  }

  @Post(':id/merge')
  @RequirePermissions('inbox.manage')
  merge(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: MergeDto) {
    return this.conversations.merge(actor, id, dto.sourceId);
  }

  @Post(':id/render-macro')
  @HttpCode(200)
  @RequirePermissions('inbox.reply')
  renderMacro(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: MacroRenderDto) {
    return this.macros.render(actor, dto.macroId, id);
  }
}

class MacroDto {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() storeId?: string | null;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) name: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(20_000) body: string;
  @ApiPropertyOptional({ type: [String], description: 'Tags added to the conversation when used' }) @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
}
class UpdateMacroDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20_000) body?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
}
class MacroQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

@ApiTags('macros')
@Controller('macros')
export class MacrosController {
  constructor(private readonly macros: MacrosService) {}

  @Get()
  @RequirePermissions('inbox.read')
  list(@Query() q: MacroQuery) {
    return this.macros.list(q.storeId);
  }

  @Post()
  @RequirePermissions('macros.manage')
  create(@CurrentActor() actor: Actor, @Body() dto: MacroDto) {
    return this.macros.create(actor, dto);
  }

  @Patch(':id')
  @RequirePermissions('macros.manage')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateMacroDto) {
    return this.macros.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('macros.manage')
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.macros.remove(actor, id);
  }
}

class UploadQuery {
  @ApiProperty() @IsString() storeId: string;
}

@ApiTags('attachments')
@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  /** multipart/form-data with a `file` field; returns an id to pass in reply.attachmentIds. */
  @Post()
  @RequirePermissions('inbox.reply')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }))
  upload(@Query() q: UploadQuery, @UploadedFile() file: { originalname: string; mimetype: string; buffer: Buffer } | undefined) {
    if (!file) throw invalid('No file uploaded (multipart field "file")');
    return this.attachments.create(q.storeId, { filename: file.originalname, contentType: file.mimetype, content: file.buffer });
  }

  @Get(':id')
  @RequirePermissions('inbox.read')
  async download(@Param('id') id: string, @Res() res: Response) {
    const a = await this.attachments.get(id);
    const inline = /^image\/(png|jpeg|gif|webp)$/.test(a.content_type);
    res.setHeader('Content-Type', inline ? a.content_type : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    res.send(await this.attachments.read(a.file_key));
  }
}
