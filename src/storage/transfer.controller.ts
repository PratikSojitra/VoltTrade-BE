import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  PayloadTooLargeException,
  Post,
  Req,
  StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';
import { istNow } from '../market/ist';
import {
  cancelImport,
  exportData,
  pendingImport,
  stageImport,
} from './transfer';

const MAX_UPLOAD = 100_000_000;

/** Moves the owner's data from one PC to another. */
@Controller('transfer')
export class TransferController {
  @Get() state() {
    return { pending: pendingImport() };
  }

  @Get('export') @Header('Cache-Control', 'no-store') export() {
    return new StreamableFile(exportData(), {
      type: 'application/gzip',
      disposition: `attachment; filename="volttrade-data-${istNow().day}.gz"`,
    });
  }

  /** The body is the file itself. */
  @Post('import') @HttpCode(200) async import(@Req() request: Request) {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of request as AsyncIterable<Buffer>) {
      size += part.length;
      if (size > MAX_UPLOAD)
        throw new PayloadTooLargeException('The file is too large');
      parts.push(part);
    }
    stageImport(Buffer.concat(parts));
    return this.state();
  }

  @Delete('import') @HttpCode(204) cancel() {
    cancelImport();
  }
}
