import {
  Body,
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
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { JournalService } from './journal.service';

class NewTradeDto {
  @IsString() @MaxLength(30) symbol: string;
  @IsOptional() @IsString() @MaxLength(100) caseId?: string;
  @IsInt({ message: 'The quantity must be a whole number' })
  @Min(1)
  @Max(10_000_000)
  qty: number;
  @IsNumber() @IsPositive() entry: number;
  @IsNumber() @IsPositive() stop: number;
  @IsNumber() @IsPositive() target: number;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}
class UpdateTradeDto {
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  @IsOptional() @IsNumber() @IsPositive() stop?: number;
  @IsOptional() @IsNumber() @IsPositive() target?: number;
  /** Closes the trade by hand at this price. */
  @IsOptional() @IsNumber() @IsPositive() exitPrice?: number;
}

class NewsDto {
  @IsString()
  @MaxLength(1000)
  @Matches(/\S/, { message: 'Write what the news says' })
  text: string;
  /** Shown as a link, so nothing but a web address may pass. */
  @IsOptional()
  @MaxLength(1000)
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'The link must start with https://' },
  )
  link?: string;
}

@Controller('journal')
export class JournalController {
  constructor(private readonly journal: JournalService) {}

  @Get() overview() {
    return this.journal.overview();
  }
  @Post() add(@Body() body: NewTradeDto) {
    return this.journal.view(this.journal.add({ ...body }));
  }
  @Patch(':id') update(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateTradeDto,
  ) {
    return this.journal.view(this.journal.update(id, body));
  }
  @Post(':id/news') addNews(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: NewsDto,
  ) {
    const news = { ...body, text: body.text.trim() };
    return this.journal.view(this.journal.addNews(id, news));
  }
  @Delete(':id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    this.journal.remove(id);
  }
}
