import { Controller, Get, Query } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsOptional, IsString } from 'class-validator';
import { RequirePermissions } from '../auth/decorators.js';
import { ReportsService } from './reports.service.js';

class RangeQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() storeId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

function range(q: RangeQuery) {
  const to = q.to ?? new Date();
  return { storeId: q.storeId, from: q.from ?? new Date(to.getTime() - 30 * 86400_000), to };
}

@ApiTags('reports')
@Controller('reports')
@RequirePermissions('reports.read')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** Volume, first response and resolution times, per-agent numbers, AI share, CSAT. */
  @Get('team')
  team(@Query() q: RangeQuery) {
    return this.reports.team(range(q));
  }

  @Get('csat-comments')
  comments(@Query() q: RangeQuery) {
    return this.reports.csatComments(range(q));
  }
}
