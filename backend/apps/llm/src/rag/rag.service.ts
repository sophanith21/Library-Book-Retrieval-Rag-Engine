
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';

// Use the same contracts import path as the other backend services.
import {
  SynthesizeQueryDto,
  SynthesizeResponse,
  CitationItem,
} from '@app/contracts';

import { OllamaService } from '../ollama/ollama.service';
import { buildRagMessages } from './prompt.template';

interface GeneratedCitation {
  chunkId: string;
  quoteSnippet: string;
}

interface GeneratedAnswer {
  overview: string;
  citations: GeneratedCitation[];
}

@Injectable()
export class RagService {
  private readonly logger = new Logger(RagService.name);

  constructor(
    private readonly ollamaService: OllamaService,
  ) {}

  async synthesize(
    input: SynthesizeQueryDto,
  ): Promise<SynthesizeResponse> {
    // 1. Validate the input
    if (!input.query?.trim()) {
      throw new BadRequestException(
        'Question cannot be empty',
      );
    }

    if (!Array.isArray(input.chunks)) {
      throw new BadRequestException(
        'Retrieved chunks must be an array',
      );
    }

    const chunks = input.chunks.filter(
      (chunk) => chunk.content?.trim(),
    );

    if (chunks.length === 0) {
      return {
        overview:
          'I could not find relevant book information to answer your question.',
        citations: [],
      };
    }

    try {
      // 2. Build the prompt
      const messages = buildRagMessages(
        input.query,
        chunks,
      );

      // 3. Ask Ollama to generate an answer
      const generatedText =
        await this.ollamaService.chat(messages);

      // 4. Parse and validate the generated JSON
      const generatedAnswer =
        this.parseGeneratedAnswer(generatedText);

      // 5. Validate citations against original chunks
      const citations = this.validateCitations(
        generatedAnswer.citations,
        chunks,
      );

      // 6. Return the shared response structure
      return {
        overview: generatedAnswer.overview,
        citations,
      };
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }

      this.logger.error(
        'RAG synthesis failed',
        error instanceof Error ? error.stack : String(error),
      );

      throw error;
    }
  }

  private parseGeneratedAnswer(
    generatedText: string,
  ): GeneratedAnswer {
    try {
      // Remove Markdown code fences if the model adds them.
      const cleanedText = generatedText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();

      const parsed: unknown = JSON.parse(cleanedText);

      if (
        typeof parsed !== 'object' ||
        parsed === null
      ) {
        throw new Error('Response must be a JSON object');
      }

      const answer = parsed as Record<string, unknown>;

      if (
        typeof answer.overview !== 'string' ||
        !Array.isArray(answer.citations)
      ) {
        throw new Error('Invalid answer structure');
      }

      const citations: GeneratedCitation[] =
        answer.citations.map((item: unknown) => {
          if (
            typeof item !== 'object' ||
            item === null
          ) {
            throw new Error('Invalid citation');
          }

          const citation =
            item as Record<string, unknown>;

          if (
            typeof citation.chunkId !== 'string' ||
            typeof citation.quoteSnippet !== 'string'
          ) {
            throw new Error('Invalid citation fields');
          }

          return {
            chunkId: citation.chunkId,
            quoteSnippet: citation.quoteSnippet,
          };
        });

      return {
        overview: answer.overview,
        citations,
      };
    } catch (error) {
      this.logger.error(
        'Could not parse Ollama response',
        error instanceof Error ? error.message : String(error),
      );

      throw new InternalServerErrorException(
        'The LLM returned an invalid response format',
      );
    }
  }

  private validateCitations(
    generatedCitations: GeneratedCitation[],
    chunks: SynthesizeQueryDto['chunks'],
  ): CitationItem[] {
    const validated: CitationItem[] = [];

    for (const citation of generatedCitations) {
      const sourceChunk = chunks.find(
        (chunk) =>
          chunk.chunkId === citation.chunkId,
      );

      // Reject citations that refer to unknown chunks.
      if (!sourceChunk) {
        this.logger.warn(
          `Rejected unknown citation chunk: ${citation.chunkId}`,
        );
        continue;
      }

      const quote = citation.quoteSnippet.trim();

      // Only accept quotations that actually appear in the source.
      if (
        !quote ||
        !sourceChunk.content.includes(quote)
      ) {
        this.logger.warn(
          `Rejected invalid quotation for chunk: ${citation.chunkId}`,
        );
        continue;
      }

      // Citation metadata comes from retrieved data,
      // not from the LLM's generated response.
      validated.push({
        chunkId: sourceChunk.chunkId,
        bookId: sourceChunk.bookId,
        title: sourceChunk.title,
        author: sourceChunk.author,
        chapterNo: sourceChunk.chapterNo,
        pageNo: sourceChunk.pageNo,
        quoteSnippet: quote,
      });
    }

    return validated;
  }
}
