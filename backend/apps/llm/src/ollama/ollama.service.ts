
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

  private readonly timeoutMs = Number(
    process.env.OLLAMA_TIMEOUT_MS ?? 120000,
  );

  async chat(messages: OllamaMessage[]): Promise<string> {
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
