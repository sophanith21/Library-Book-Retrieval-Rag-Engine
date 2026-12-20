
import {
  GatewayTimeoutException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  InternalServerErrorException,
} from '@nestjs/common';

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface OllamaChatResponse {
  model?: string;
  message?: {
    role: string;
    content: string;
  };
  done?: boolean;
  error?: string;
}

@Injectable()
export class OllamaService {
  private readonly logger = new Logger(OllamaService.name);

  private readonly host =
    process.env.OLLAMA_HOST ?? 'http://localhost:11434';

  private readonly model =
    process.env.OLLAMA_MODEL ?? 'llama3.2:latest';

  /** How long Ollama keeps the model in memory after a request. */
  private readonly keepAlive = process.env.OLLAMA_KEEP_ALIVE ?? '30m';

  /** Hard cap on generated tokens (~8 tok/s on CPU, so 350 ≈ 45 s max). */
  private readonly maxTokens = Number(process.env.OLLAMA_NUM_PREDICT ?? 350);

  private readonly timeoutMs = Number(
    process.env.OLLAMA_TIMEOUT_MS ?? 120000,
  );

  /**
   * @param format 'json' for any valid JSON, or a JSON schema object to force
   *   an exact shape (Ollama structured outputs).
   */
  async chat(
    messages: OllamaMessage[],
    format: 'json' | Record<string, unknown> = 'json',
  ): Promise<string> {
    const controller = new AbortController();

    const timeout = setTimeout(
      () => controller.abort(),
      this.timeoutMs,
    );

    try {
      const response = await fetch(
        `${this.host.replace(/\/+$/, '')}/api/chat`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: this.model,
            messages,
            stream: false,
            // Constrain output; small models otherwise add prose around the
            // JSON or drop required fields.
            format,
            // Low temperature keeps answers grounded and quotes verbatim.
            options: { temperature: 0.2, num_predict: this.maxTokens },
            // Avoid reloading the model after the default 5 idle minutes.
            keep_alive: this.keepAlive,
          }),
          signal: controller.signal,
        },
      );

      const result =
        (await response.json()) as OllamaChatResponse;

      if (!response.ok) {
        throw new ServiceUnavailableException(
          result.error ?? 'Ollama request failed',
        );
      }

      const content = result.message?.content?.trim();

      if (!content) {
        throw new InternalServerErrorException(
          'Ollama returned an empty response',
        );
      }

      return content;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      if (controller.signal.aborted) {
        throw new GatewayTimeoutException(
          'Ollama request timed out',
        );
      }

      this.logger.error(
        'Failed to communicate with Ollama',
        error instanceof Error ? error.stack : String(error),
      );

      throw new ServiceUnavailableException(
        'Could not communicate with Ollama',
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
