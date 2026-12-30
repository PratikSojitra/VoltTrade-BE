import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BrokerError } from '../../broker/angel.client';
import { IntradayService, TIMEFRAMES } from './intraday.service';
import type { Timeframe } from './intraday.service';

class IntradayQuery {
  @IsString() @MaxLength(30) symbol: string;
  @IsIn(Object.keys(TIMEFRAMES)) tf: Timeframe;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5000) limit?: number;
  /** Only candles that start before this time, in seconds since 1970. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) before?: number;
}
class LoadDto {
  @IsString() @MaxLength(30) symbol: string;
}

@Controller('intraday')
export class IntradayController {
  constructor(private readonly intraday: IntradayService) {}

  /** What is stored, adjusted for splits and bonuses. Never calls the broker. */
  @Get() candles(@Query() { symbol, tf, limit = 1500, before }: IntradayQuery) {
    return this.intraday.view(symbol, tf, limit, before);
  }

  /** Downloads the newest missing days: first the last 100, then older ones. */
  @Post('load') @HttpCode(204) async load(@Body() { symbol }: LoadDto) {
    try {
      await this.intraday.load(symbol);
    } catch (error) {
      if (error instanceof BrokerError)
        throw new BadRequestException(error.message);
      throw error;
    }
  }
}
