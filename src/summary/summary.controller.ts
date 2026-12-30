import { Controller, Get } from '@nestjs/common';
import { BotStore } from '../bot/bot.store';
import { JournalService } from '../journal/journal.service';
import { CandleStore } from '../market/candle.store';
import { PatternsService } from '../training/patterns.service';
import { daySummary, isBehind } from './summary';

@Controller('summary')
export class SummaryController {
  constructor(
    private readonly candles: CandleStore,
    private readonly bots: BotStore,
    private readonly journal: JournalService,
    private readonly patterns: PatternsService,
  ) {}

  /** null before the first prices. */
  @Get() summary() {
    const day = this.candles.completeThrough;
    if (!day) return null;
    return {
      ...daySummary(
        day,
        this.bots.accounts,
        this.journal.overview().trades,
        this.patterns.all(),
      ),
      isBehind: isBehind(day),
    };
  }
}
