import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { COST_PCT, HOLD_BARS } from '../engine/exit';
import { PATTERNS } from '../engine/types';
import type { PatternType } from '../engine/types';
import { BacktestService } from './backtest.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

class BacktestDto {
  @IsOptional() @IsIn(PATTERNS) pattern?: PatternType;
  @Matches(DAY) from: string;
  @Matches(DAY) to: string;
  /** The scanner reports nothing below 55. */
  @IsOptional() @IsNumber() @Min(55) @Max(100) minScore?: number;
  @IsOptional() @IsInt() @Min(1) @Max(120) holdBars?: number;
  /** Percent of the entry value, both ways together. */
  @IsOptional() @IsNumber() @Min(0) @Max(5) costPct?: number;
}

@Controller('backtests')
export class BacktestController {
  constructor(private readonly backtests: BacktestService) {}

  @Get() list() {
    return this.backtests.all();
  }
  @Post() run(@Body() b: BacktestDto) {
    if (b.from >= b.to)
      throw new BadRequestException(
        'The first day must be before the last day',
      );
    return this.backtests.run({
      pattern: b.pattern ?? null,
      from: b.from,
      to: b.to,
      minScore: b.minScore ?? 55,
      holdBars: b.holdBars ?? HOLD_BARS,
      costPct: b.costPct === undefined ? COST_PCT : b.costPct / 100,
    });
  }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) {
    return this.backtests.get(id);
  }
  @Delete(':id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    this.backtests.remove(id);
  }
}
