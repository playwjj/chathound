import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { clientIp } from '../auth/actor.js';
import { Public, RequirePermissions } from '../auth/decorators.js';
import { CsatService } from './csat.service.js';

class AnswerDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5) rating: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) comment?: string;
}

@ApiTags('csat')
@Controller()
export class CsatController {
  constructor(private readonly csat: CsatService) {}

  /** Public rating page data (link from the survey email). */
  @Public()
  @Get('csat/:token')
  view(@Param('token') token: string) {
    return this.csat.view(token);
  }

  @Public()
  @Post('csat/:token')
  @HttpCode(200)
  answer(@Param('token') token: string, @Body() dto: AnswerDto, @Req() req: Request) {
    return this.csat.answer(token, clientIp(req), dto);
  }

  @Get('conversations/:id/csat')
  @RequirePermissions('inbox.read')
  forConversation(@Param('id') id: string) {
    return this.csat.forConversation(id);
  }
}
