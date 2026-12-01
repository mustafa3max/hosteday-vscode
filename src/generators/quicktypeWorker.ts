import { parentPort } from 'worker_threads';
import {
  generateQuicktypeFiles,
  generateQuicktypeFilesFromSchemas,
  getQuicktypeLanguages,
  GeneratedQuicktypeFile,
  QuicktypeGenerationOptions,
  QuicktypeLanguage,
} from './quicktypeEngine';

interface WorkerRequest {
  readonly kind: 'languages' | 'generate' | 'generateSchemas';
  readonly json?: string;
  readonly modelName?: string;
  readonly language?: string;
  readonly schemas?: readonly { readonly name: string; readonly schema: string }[];
  readonly options?: QuicktypeGenerationOptions;
}

interface WorkerResponse {
  readonly ok: boolean;
  readonly languages?: QuicktypeLanguage[];
  readonly files?: GeneratedQuicktypeFile[];
  readonly error?: string;
}

parentPort?.on('message', async (request: WorkerRequest) => {
  let response: WorkerResponse;
  try {
    if (request.kind === 'languages') {
      response = { ok: true, languages: getQuicktypeLanguages() };
    } else if (
      request.kind === 'generate' &&
      typeof request.json === 'string' &&
      typeof request.modelName === 'string' &&
      typeof request.language === 'string'
    ) {
      response = {
        ok: true,
        files: await generateQuicktypeFiles(
          request.json,
          request.modelName,
          request.language,
          request.options
        ),
      };
    } else if (
      request.kind === 'generateSchemas' &&
      Array.isArray(request.schemas) &&
      typeof request.language === 'string'
    ) {
      response = {
        ok: true,
        files: await generateQuicktypeFilesFromSchemas(
          request.schemas,
          request.language,
          request.options
        ),
      };
    } else {
      throw new Error('Invalid Quicktype worker request.');
    }
  } catch (error) {
    response = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  parentPort?.postMessage(response);
});
