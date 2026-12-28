import { Controller, Get, NotFoundException, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PATTERNS } from '../engine/types';
import type { PatternType } from '../engine/types';
import { PatternsService } from './patterns.service';

const STATUSES = [
  'WAITING',
  'ACTIVE',
  'TARGET',
  'STOP',
  'TIMEOUT',
  'NOT_ENTERED',
] as const;

class PatternsQuery {
  @IsOptional() @IsString() @MaxLength(30) symbol?: string;
  @IsOptional() @IsIn(PATTERNS) pattern?: PatternType;
  /** OPEN means a trade could still be running: waiting or active. */
  @IsOptional() @IsIn(['OPEN', ...STATUSES]) status?: string;
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  minScore?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2000) limit?: number;
}

@Controller('patterns')
export class PatternsController {
  constructor(private readonly patterns: PatternsService) {}

  @Get() list(@Query() q: PatternsQuery) {
    const matches = this.patterns
      .all()
      .filter(
        (p) =>
          (!q.symbol || p.symbol === q.symbol) &&
          (!q.pattern || p.pattern === q.pattern) &&
          (!q.status ||
            (q.status === 'OPEN'
              ? p.status === 'WAITING' || p.status === 'ACTIVE'
              : p.status === q.status)) &&
          p.matchScore >= (q.minScore ?? 0),
      );
    return {
      total: matches.length,
      patterns: matches.slice(0, q.limit ?? 100),
    };
  }

  @Get('shape') shape(@Query('id') id: string) {
    const shape = this.patterns.shape(String(id));
    if (!shape) throw new NotFoundException('That pattern does not exist');
    return shape;
  }
}
