import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length } from 'class-validator';
import { ReviewService } from './review.service';

class ReviewQuery {
  @IsOptional() @Type(() => Number) @IsInt() accountId?: number;
}
class CreateReviewDto {
  @IsInt() providerId: number;
  @IsString() @Length(1, 200) model: string;
  /** Leave out for the journal. */
  @IsOptional() @IsInt() accountId?: number;
}

@Controller('reviews')
export class ReviewController {
  constructor(private readonly reviews: ReviewService) {}

  @Get() list(@Query() { accountId }: ReviewQuery) {
    return this.reviews.list(accountId ?? null);
  }
  @Post() create(@Body() { providerId, model, accountId }: CreateReviewDto) {
    return this.reviews.create(providerId, model, accountId ?? null);
  }
}
