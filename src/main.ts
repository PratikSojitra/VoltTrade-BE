import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { applyPendingImport } from './storage/transfer';

async function bootstrap() {
  // The data folder can be set in .env. After this line the services open their files.
  await ConfigModule.envVariablesLoaded;
  if (applyPendingImport())
    new Logger('Import').log('Loaded the data from the other PC');
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  // Only this PC can reach the app. The pages and the start script expect this port.
  await app.listen(4000, '127.0.0.1');
}
void bootstrap();
