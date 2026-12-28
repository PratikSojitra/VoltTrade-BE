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
  @Delete(':id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    this.journal.remove(id);
  }
}
