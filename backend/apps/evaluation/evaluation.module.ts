import { forwardRef, Module } from '@nestjs/common';

import { RetrievalModule } from '../retrieval/src/retrieval.module';
import { EvaluationController } from './evaluation.controller';
import { EvaluationService } from './evaluation.service';
import { MiniLmEvaluationService } from './minilm-evaluation.service';

@Module({
  imports: [forwardRef(() => RetrievalModule)],
  controllers: [EvaluationController],
  providers: [EvaluationService, MiniLmEvaluationService],
  exports: [EvaluationService],
})
export class EvaluationModule {}
