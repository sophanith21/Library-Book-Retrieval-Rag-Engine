import { Body, Controller, Inject, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { EvalMiniLmDto, PATTERNS, SERVICES } from '@app/contracts';
import { rpc } from './rpc-client';

@ApiTags('evaluation')
@Controller('evaluation')
export class MiniLmEvaluationGatewayController {
  constructor(
    @Inject(SERVICES.RETRIEVAL) private readonly client: ClientProxy,
  ) {}

  /** POST /evaluation/minilm */
  @Post('minilm')
  @ApiOperation({
    summary:
      'Run a query through hybrid search and compare its ranking with all-MiniLM-L6-v2 semantic similarity',
  })
  @ApiBody({ type: EvalMiniLmDto })
  evaluate(@Body() dto: EvalMiniLmDto) {
    return rpc(this.client, PATTERNS.RETRIEVAL.EVAL_MINILM, dto, {
      service: 'Retrieval',
    });
  }
}
