import { Controller, Get, Header, StreamableFile } from '@nestjs/common';
import { createReadStream } from 'fs';
import { dataPath } from '../storage/json-file';
import { TRAINING_FILE } from './training.store';

@Controller('training')
export class TrainingController {
  /** The whole training file, to back up or to give to another AI. */
  @Get('export') @Header('Cache-Control', 'no-store') export() {
    return new StreamableFile(createReadStream(dataPath(TRAINING_FILE)), {
      type: 'application/x-ndjson',
      disposition: `attachment; filename="volttrade-${TRAINING_FILE}"`,
    });
  }
}
