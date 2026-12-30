import {
  BadRequestException,
  Body,
  ConflictException,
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
import { AngelClient, BrokerError } from '../../broker/angel.client';
import { SyncService } from '../sync.service';
import { BrokerCheck } from './broker-check';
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
  constructor(
    private readonly intraday: IntradayService,
    private readonly check: BrokerCheck,
    private readonly angel: AngelClient,
    private readonly sync: SyncService,
  ) {}

  @Get('check') checkState() {
    return this.check.state();
  }

  /** Runs in the background: it takes over a minute. */
  @Post('check') @HttpCode(202) startCheck() {
    if (!this.angel.isConnected)
      throw new BadRequestException('Connect Angel One first');
    // Both together could go over the limit, and the check would blame Angel One.
    if (this.sync.progress)
      throw new ConflictException(
        'Prices are being updated. Try again when that has finished.',
      );
    void this.check.start();
    return this.check.state();
  }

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
