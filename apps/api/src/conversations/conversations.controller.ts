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
import { parseConditionParam } from '../attributes/conditions.js';
import { AttachmentsService } from './attachments.service.js';
import { ConversationsService, PRIORITIES, STATUSES, type ConversationStatus } from './conversations.service.js';
import { MacrosService } from './macros.service.js';
import { ParticipantsService } from './participants.service.js';
import { AccessService } from '../auth/access.service.js';

class ListConversationsQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: string;
  @ApiPropertyOptional({ description: 'me, unassigned, or a user id' }) @IsOptional() @IsString() assignee?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() channelId?: string;
  @ApiPropertyOptional({ description: "A team id, 'mine' (my teams) or 'none'" }) @IsOptional() @IsString() teamId?: string;
  @ApiPropertyOptional({ enum: PRIORITIES }) @IsOptional() @IsIn(PRIORITIES) priority?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) intent?: string;
  @ApiPropertyOptional({ enum: ['A', 'B', 'C'] }) @IsOptional() @IsIn(['A', 'B', 'C']) aiTier?: string;
  @ApiPropertyOptional({ description: 'Waiting for a reply past the SLA' }) @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() slaOverdue?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() customerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tag?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() needsHuman?: boolean;
  @ApiPropertyOptional({ description: "'me' or a user id: conversations with a note mentioning them" }) @IsOptional() @IsString() mentioned?: string;
  @ApiPropertyOptional({ description: "'me' or a user id: conversations they follow" }) @IsOptional() @IsString() participant?: string;
  @ApiPropertyOptional({ description: 'Search text, customer email, or #number' }) @IsOptional() @IsString() @MaxLength(200) q?: string;
  @ApiPropertyOptional({
    type: [String],
    description: 'Custom attribute filters, repeatable: <conversation|customer>.<key>:<eq|ne|set|unset|gt|lt>[:<value>], e.g. customer.plan:eq:gold',
  })
  @IsOptional()
  @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  attr?: string[];
}

class CountsQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
}

class UpdateConversationDto {
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: ConversationStatus;
  @ApiPropertyOptional({ enum: PRIORITIES }) @IsOptional() @IsIn(PRIORITIES) priority?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() assigneeId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Hand the conversation to a team (null removes it)' }) @IsOptional() @IsString() teamId?: string | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() snoozedUntil?: Date;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) tags?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() needsHuman?: boolean;
}

class ParticipantDto {
  @ApiProperty({ description: "A user id, or 'me'" }) @IsString() @MaxLength(26) userId!: string;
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
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() teamId?: string | null;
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
    private readonly access: AccessService,
    private readonly participants: ParticipantsService,
  ) {}

  /** Agents following this conversation (they get its new-message notifications). */
  @Get(':id/participants')
  @RequirePermissions('inbox.read')
  async listParticipants(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.conversation(actor, id);
    return this.participants.list(id);
  }

  /** Follow ('me') or add a colleague. */
  @Post(':id/participants')
  @RequirePermissions('inbox.read')
  async addParticipant(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: ParticipantDto) {
    await this.access.conversation(actor, id);
    const userId = dto.userId === 'me' ? actor.userId : dto.userId;
    if (!userId) throw invalid('Only signed-in agents can follow conversations');
    if (userId !== actor.userId && !can(actor, 'inbox.reply')) throw new ApiError(403, 'forbidden', 'Adding colleagues needs the reply permission');
    return this.participants.add(actor, id, userId);
  }

  /** Unfollow ('me'); removing someone else needs inbox.manage. */
  @Delete(':id/participants/:userId')
  @RequirePermissions('inbox.read')
  async removeParticipant(@CurrentActor() actor: Actor, @Param('id') id: string, @Param('userId') userId: string) {
    await this.access.conversation(actor, id);
    const uid = userId === 'me' ? actor.userId : userId;
    if (!uid) throw invalid('Only signed-in agents can follow conversations');
    if (uid !== actor.userId && !can(actor, 'inbox.manage')) throw new ApiError(403, 'forbidden', 'Removing colleagues needs the inbox manage permission');
    return this.participants.remove(id, uid);
  }

  @Get()
  @RequirePermissions('inbox.read')
  list(@CurrentActor() actor: Actor, @Query() q: ListConversationsQuery) {
    const { attr, ...rest } = q;
    return this.conversations.list(actor, { ...rest, attributes: (attr ?? []).map(parseConditionParam), ...this.access.scope(actor, q.storeId) });
  }

  @Get('tags')
  @RequirePermissions('inbox.read')
  tags(@CurrentActor() actor: Actor, @Query() q: CountsQuery) {
    const s = this.access.scope(actor, q.storeId);
    return this.conversations.topTags(s.storeId, s.storeIds);
  }

  @Get('counts')
  @RequirePermissions('inbox.read')
  counts(@CurrentActor() actor: Actor, @Query() q: CountsQuery) {
    const s = this.access.scope(actor, q.storeId);
    return this.conversations.counts(actor, s.storeId, s.storeIds);
  }

  /** Change many conversations at once (status, assignee, priority, tags). */
  @Post('bulk')
  @HttpCode(200)
  @RequirePermissions('inbox.manage')
  async bulk(@CurrentActor() actor: Actor, @Body() dto: BulkDto) {
    // Conversations of other stores count as not found.
    const allowed: string[] = [];
    for (const id of dto.ids) if (await this.access.conversation(actor, id).then(() => true, () => false)) allowed.push(id);
    const r = await this.conversations.bulk(actor, allowed, dto);
    const missing = [...new Set(dto.ids)].filter((id) => !allowed.includes(id));
    return { updated: r.updated, failed: r.failed + missing.length, results: [...r.results, ...missing.map((id) => ({ id, ok: false, error: 'Conversation not found' }))] };
  }

  @Get(':id')
  @RequirePermissions('inbox.read')
  async get(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.conversation(actor, id);
    return this.conversations.get(id);
  }

  @Get(':id/messages')
  @RequirePermissions('inbox.read')
  async messages(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.conversation(actor, id);
    return this.conversations.messages(id);
  }

  @Patch(':id')
  @RequirePermissions('inbox.manage')
  async update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateConversationDto) {
    await this.access.conversation(actor, id);
    return this.conversations.update(actor, id, dto);
  }

  @Post(':id/reply')
  @RequirePermissions('inbox.reply')
  async reply(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: ReplyDto) {
    await this.access.conversation(actor, id);
    if (dto.status && dto.status !== 'pending' && !can(actor, 'inbox.manage')) {
      throw new ApiError(403, 'forbidden', 'Missing permission', { missing: ['inbox.manage'] });
    }
    return this.conversations.reply(actor, id, dto);
  }

  @Post(':id/notes')
  @RequirePermissions('inbox.reply')
  async note(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: NoteDto) {
    await this.access.conversation(actor, id);
    return this.conversations.note(actor, id, dto);
  }

  @Post(':id/merge')
  @RequirePermissions('inbox.manage')
  async merge(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: MergeDto) {
    await this.access.conversation(actor, id);
    await this.access.conversation(actor, dto.sourceId);
    return this.conversations.merge(actor, id, dto.sourceId);
  }

  @Post(':id/render-macro')
  @HttpCode(200)
  @RequirePermissions('inbox.reply')
  async renderMacro(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: MacroRenderDto) {
    await this.access.conversation(actor, id);
    await this.access.macro(actor, dto.macroId);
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
  constructor(
    private readonly macros: MacrosService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @RequirePermissions('inbox.read')
  list(@CurrentActor() actor: Actor, @Query() q: MacroQuery) {
    const s = this.access.scope(actor, q.storeId);
    return this.macros.list(s.storeId, s.storeIds);
  }

  @Post()
  @RequirePermissions('macros.manage')
  create(@CurrentActor() actor: Actor, @Body() dto: MacroDto) {
    // Macros for all stores are for agents who see all stores.
    if (dto.storeId) this.access.assertStore(actor, dto.storeId);
    else if (actor.storeIds) throw new ApiError(403, 'forbidden', 'Pick a store: you only work on some stores');
    return this.macros.create(actor, dto);
  }

  @Patch(':id')
  @RequirePermissions('macros.manage')
  async update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateMacroDto) {
    await this.access.macro(actor, id);
    return this.macros.update(actor, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('macros.manage')
  async remove(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.access.macro(actor, id);
    await this.macros.remove(actor, id);
  }
}

class UploadQuery {
  @ApiProperty() @IsString() storeId: string;
}

@ApiTags('attachments')
@Controller('attachments')
export class AttachmentsController {
  constructor(
    private readonly attachments: AttachmentsService,
    private readonly access: AccessService,
  ) {}

  /** multipart/form-data with a `file` field; returns an id to pass in reply.attachmentIds. */
  @Post()
  @RequirePermissions('inbox.reply')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }))
  upload(@CurrentActor() actor: Actor, @Query() q: UploadQuery, @UploadedFile() file: { originalname: string; mimetype: string; buffer: Buffer } | undefined) {
    this.access.assertStore(actor, q.storeId);
    if (!file) throw invalid('No file uploaded (multipart field "file")');
    return this.attachments.create(q.storeId, { filename: file.originalname, contentType: file.mimetype, content: file.buffer });
  }

  @Get(':id')
  @RequirePermissions('inbox.read')
  async download(@CurrentActor() actor: Actor, @Param('id') id: string, @Res() res: Response) {
    await this.access.attachment(actor, id);
    const a = await this.attachments.get(id);
    const inline = /^image\/(png|jpeg|gif|webp)$/.test(a.content_type);
    res.setHeader('Content-Type', inline ? a.content_type : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    res.send(await this.attachments.read(a.file_key));
  }
}
