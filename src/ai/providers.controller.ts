import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BotStore } from '../bot/bot.store';
import type { ProviderKind } from './llm.client';
import { ProvidersService } from './providers.service';

class AddProviderDto {
  @IsString() @Length(1, 40) name: string;
  @IsIn(['ANTHROPIC', 'OPENAI_COMPATIBLE']) kind: ProviderKind;
  @IsOptional() @IsString() @MaxLength(300) baseUrl?: string;
  @IsOptional() @IsString() @MaxLength(500) apiKey?: string;
}
class ChangeProviderDto {
  @IsOptional() @IsString() @Length(1, 500) apiKey?: string;
  /** null: no limit. */
  @IsOptional() @IsInt() @Min(1) @Max(1000) callsPerMinute?: number | null;
}
class TestDto {
  @IsString() @Length(1, 200) model: string;
}

@Controller('ai/providers')
export class ProvidersController {
  constructor(
    private readonly providers: ProvidersService,
    private readonly bots: BotStore,
  ) {}

  @Get() list() {
    return this.providers.list();
  }
  @Post() add(@Body() body: AddProviderDto) {
    return this.providers.add(body);
  }
  @Patch(':id') change(
    @Param('id', ParseIntPipe) id: number,
    @Body() { apiKey, callsPerMinute }: ChangeProviderDto,
  ) {
    if (!apiKey && callsPerMinute === undefined)
      throw new BadRequestException('There is nothing to change');
    if (callsPerMinute !== undefined)
      this.providers.setLimit(id, callsPerMinute);
    return apiKey ? this.providers.setKey(id, apiKey) : this.providers.view(id);
  }
  @Delete(':id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    const user = this.bots.accounts.find((a) => a.providerId === id);
    if (user)
      throw new ConflictException(
        `The bot account "${user.name}" uses this provider. Delete that account first.`,
      );
    this.providers.remove(id);
  }
  @Get(':id/models') models(@Param('id', ParseIntPipe) id: number) {
    return this.providers.models(id);
  }
  @Post(':id/test') @HttpCode(200) test(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: TestDto,
  ) {
    return this.providers.test(id, body.model);
  }
}
