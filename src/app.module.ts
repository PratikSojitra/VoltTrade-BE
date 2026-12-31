import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ProvidersController } from './ai/providers.controller';
import { ProvidersService } from './ai/providers.service';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { BacktestController } from './backtest/backtest.controller';
import { BacktestService } from './backtest/backtest.service';
import { BotController } from './bot/bot.controller';
import { BotRunner } from './bot/bot.runner';
import { BotStore } from './bot/bot.store';
import { Brains } from './bot/brains';
import { ChatService } from './bot/chat.service';
import { AngelClient } from './broker/angel.client';
import { HealthController } from './health.controller';
import { JournalController } from './journal/journal.controller';
import { JournalService } from './journal/journal.service';
import { CandleStore } from './market/candle.store';
import { BrokerCheck } from './market/intraday/broker-check';
import { IntradayController } from './market/intraday/intraday.controller';
import { IntradayService } from './market/intraday/intraday.service';
import { MarketDb } from './market/intraday/market.db';
import { StatusController } from './market/status.controller';
import { StocksController } from './market/stocks.controller';
import { SyncService } from './market/sync.service';
import { CaseService } from './training/case.service';
import { ModelService } from './training/model.service';
import { PatternsController } from './training/patterns.controller';
import { PatternsService } from './training/patterns.service';
import { TrainingController } from './training/training.controller';
import { ReviewController } from './review/review.controller';
import { ReviewService } from './review/review.service';
import { BackupService } from './storage/backup.service';
import { TransferController } from './storage/transfer.controller';
import { SummaryController } from './summary/summary.controller';
import { TrainingStore } from './training/training.store';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), ScheduleModule.forRoot()],
  controllers: [
    HealthController,
    AuthController,
    StatusController,
    ProvidersController,
    BotController,
    TrainingController,
    StocksController,
    PatternsController,
    JournalController,
    BacktestController,
    ReviewController,
    TransferController,
    SummaryController,
    IntradayController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    AuthService,
    AngelClient,
    CandleStore,
    MarketDb,
    IntradayService,
    BrokerCheck,
    TrainingStore,
    CaseService,
    PatternsService,
    ModelService,
    ProvidersService,
    BotStore,
    Brains,
    ChatService,
    BotRunner,
    JournalService,
    BacktestService,
    ReviewService,
    BackupService,
    SyncService,
  ],
})
export class AppModule {}
