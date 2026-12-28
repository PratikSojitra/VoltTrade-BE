import {
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Put,
  Query,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { readJson, writeJson } from '../storage/json-file';
import { CandleStore, Stock } from './candle.store';

class CandlesQuery {
  @IsString() @MaxLength(30) symbol: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5000) limit?: number;
}

const WATCHLIST_FILE = 'watchlist.json';

@Controller()
export class StocksController {
  private readonly watchlist = new Set(readJson<string[]>(WATCHLIST_FILE, []));

  constructor(private readonly candles: CandleStore) {}

  /** Every stock with its latest close, compared with the close before it. */
  @Get('stocks') list() {
    return this.candles.stocks.flatMap(({ symbol, name }) => {
      const { day, close } = this.candles.bars(symbol);
      if (day.length < 2) return [];
      const [previous, last] = close.slice(-2);
      return {
        symbol,
        name,
        day: day.at(-1)!,
        close: last,
        change: last - previous,
        changePct: 100 * (last / previous - 1),
        isWatched: this.watchlist.has(symbol),
      };
    });
  }

  /** Daily candles, oldest first, adjusted for splits and bonuses. */
  @Get('candles') candlesOf(@Query() { symbol, limit = 1500 }: CandlesQuery) {
    const stock = this.find(symbol);
    const b = this.candles.bars(symbol);
    const from = Math.max(0, b.day.length - limit);
    return {
      symbol,
      name: stock.name,
      candles: b.day.slice(from).map((day, k) => {
        const i = from + k;
        return {
          day,
          open: b.open[i],
          high: b.high[i],
          low: b.low[i],
          close: b.close[i],
          volume: b.volume[i],
        };
      }),
    };
  }

  @Put('watchlist/:symbol') @HttpCode(204) watch(
    @Param('symbol') symbol: string,
  ) {
    this.find(symbol);
    this.watchlist.add(symbol);
    this.save();
  }

  @Delete('watchlist/:symbol') @HttpCode(204) unwatch(
    @Param('symbol') symbol: string,
  ) {
    this.find(symbol);
    this.watchlist.delete(symbol);
    this.save();
  }

  private save(): void {
    writeJson(WATCHLIST_FILE, [...this.watchlist]);
  }

  private find(symbol: string): Stock {
    const stock = this.candles.stocks.find((s) => s.symbol === symbol);
    if (!stock)
      throw new NotFoundException(`${symbol} is not in the Nifty 50 list`);
    return stock;
  }
}
