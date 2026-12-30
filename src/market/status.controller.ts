import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
} from '@nestjs/common';
import { Matches } from 'class-validator';
import { BotStore } from '../bot/bot.store';
import { checkAccount } from '../bot/check';
import { AngelClient, BrokerError } from '../broker/angel.client';
import { BackupService } from '../storage/backup.service';
import { TrainingStore } from '../training/training.store';
import { CandleStore } from './candle.store';
import { SyncService } from './sync.service';

class ConnectDto {
  @Matches(/^\d{4,6}$/, { message: 'The PIN has 4 to 6 digits' }) pin: string;
  @Matches(/^\d{6}$/, { message: 'The code has 6 digits' }) totp: string;
}

@Controller()
export class StatusController {
  constructor(
    private readonly angel: AngelClient,
    private readonly candles: CandleStore,
    private readonly sync: SyncService,
    private readonly training: TrainingStore,
    private readonly backup: BackupService,
    private readonly bots: BotStore,
  ) {}

  @Get('status') status() {
    let finished = 0;
    for (const c of this.training.cases.values()) if (c.result) finished++;
    return {
      broker: {
        configured: this.angel.isConfigured,
        connected: this.angel.isConnected,
      },
      pricesThrough: this.candles.completeThrough,
      stocks: this.candles.symbols().length,
      progress: this.sync.progress,
      problem: this.sync.problem,
      warnings: [...this.sync.warnings, ...this.botWarnings()],
      lastBackup: this.backup.lastDay(),
      training: {
        patterns: this.training.cases.size,
        finished,
        decisions: this.training.allDecisions().length,
      },
    };
  }

  /** One line for each bot, or a broken file would fill the dashboard. */
  private botWarnings(): string[] {
    return this.bots.accounts.flatMap((account) => {
      const { problems } = checkAccount(account, this.candles);
      if (!problems.length) return [];
      const more =
        problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
      return `The self-check of the bot "${account.name}" found a mistake: ${problems[0]}${more}. Do not trust its results until this is solved.`;
    });
  }

  @Post('broker/session') @HttpCode(200) async connect(
    @Body() body: ConnectDto,
  ) {
    try {
      await this.angel.login(body.pin, body.totp);
    } catch (error) {
      // Not 401: that would send the browser to the login page.
      if (error instanceof BrokerError)
        throw new BadRequestException(error.message);
      throw error;
    }
    void this.sync.start();
    return this.status();
  }

  @Delete('broker/session') @HttpCode(204) async disconnect() {
    try {
      await this.angel.logout();
    } catch (error) {
      if (!(error instanceof BrokerError)) throw error; // the local session is gone either way
    }
  }

  @Post('sync') @HttpCode(202) update() {
    void this.sync.start();
    return { started: true };
  }
}
