import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  // Only this PC can reach the app. The pages and the start script expect this port.
  await app.listen(4000, '127.0.0.1');
}
void bootstrap();
