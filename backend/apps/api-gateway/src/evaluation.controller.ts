import { Body, Controller, Inject, Patch, Post } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  EvalCalculateNdcgDto,
  EvalPoolChunksDto,
  EvalUpdateQrelsDto,
  PATTERNS,
  SERVICES,
} from '@app/contracts';
import { rpc } from './rpc-client';

@ApiTags('evaluation')
@Controller('evaluation')
export class EvaluationGatewayController {
  constructor(
    @Inject(SERVICES.RETRIEVAL) private readonly client: ClientProxy,
  ) {}

  /** POST /evaluation/pool */
  @Post('pool')
  @ApiOperation({
    summary: 'Pool unique top-K chunks from BM25, dense and hybrid results',
  })
  @ApiBody({ type: EvalPoolChunksDto })
  pool(@Body() dto: EvalPoolChunksDto) {
    return rpc(this.client, PATTERNS.RETRIEVAL.EVAL_POOL, dto, {
      service: 'Retrieval',
    });
  }

  /** PATCH /evaluation/qrels */
  @Patch('qrels')
  @ApiOperation({ summary: 'Apply human relevance judgments to qrels' })
  @ApiBody({ type: EvalUpdateQrelsDto })
  updateQrels(@Body() dto: EvalUpdateQrelsDto) {
    return rpc(this.client, PATTERNS.RETRIEVAL.EVAL_UPDATE_QRELS, dto, {
      service: 'Retrieval',
    });
  }

  /** POST /evaluation/ndcg */
  @Post('ndcg')
  @ApiOperation({ summary: 'Calculate NDCG@K for a ranked list of chunks' })
  @ApiBody({ type: EvalCalculateNdcgDto })
  ndcg(@Body() dto: EvalCalculateNdcgDto) {
    return rpc(this.client, PATTERNS.RETRIEVAL.EVAL_NDCG, dto, {
      service: 'Retrieval',
    });
  }
}
