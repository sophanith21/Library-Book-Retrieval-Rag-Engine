import { forwardRef, Module } from '@nestjs/common';

import { RetrievalModule } from '../retrieval/src/retrieval.module';
import { EvaluationController } from './evaluation.controller';
import { EvaluationService } from './evaluation.service';

@Module({
  imports: [forwardRef(() => RetrievalModule)],
  controllers: [EvaluationController],
  providers: [EvaluationService],
  exports: [EvaluationService],
})
export class EvaluationModule {}
