import * as path from 'path';
import { Worker } from 'worker_threads';
import type {
  GeneratedQuicktypeFile,
  QuicktypeGenerationOptions,
  QuicktypeLanguage,
} from './quicktypeEngine';

interface WorkerResponse {
  readonly ok: boolean;
  readonly languages?: QuicktypeLanguage[];
  readonly files?: GeneratedQuicktypeFile[];
  readonly error?: string;
}

interface WorkerRequest {
  readonly kind: 'languages' | 'generate' | 'generateSchemas';
  readonly json?: string;
  readonly modelName?: string;
  readonly language?: string;
  readonly schemas?: readonly { readonly name: string; readonly schema: string }[];
  readonly options?: QuicktypeGenerationOptions;
}

export class QuicktypeWorkerClient {
  private readonly workers = new Set<Worker>();

  constructor(
    private readonly workerPath = path.join(__dirname, 'quicktypeWorker.js')
  ) {}

  public getLanguages(): Promise<QuicktypeLanguage[]> {
    return this.run({ kind: 'languages' }).then((response) => {
      if (!response.languages) {
        throw new Error('Quicktype did not return its supported languages.');
      }
      return response.languages;
    });
  }

  public generate(
    json: string,
    modelName: string,
    language: string,
    options: QuicktypeGenerationOptions = {}
  ): Promise<GeneratedQuicktypeFile[]> {
    return this.run({ kind: 'generate', json, modelName, language, options }).then(
      (response) => {
        if (!response.files) {
          throw new Error('Quicktype did not return generated files.');
        }
        return response.files;
      }
    );
  }

  public generateSchemas(
    schemas: readonly { readonly name: string; readonly schema: string }[],
    language: string,
    options: QuicktypeGenerationOptions = {}
  ): Promise<GeneratedQuicktypeFile[]> {
    return this.run({
      kind: 'generateSchemas',
      schemas,
      language,
      options,
    }).then((response) => {
      if (!response.files) {
        throw new Error('Quicktype did not return generated files.');
      }
      return response.files;
    });
  }

  public dispose(): void {
    for (const worker of this.workers) {
      void worker.terminate();
    }
    this.workers.clear();
  }

  private run(request: WorkerRequest): Promise<WorkerResponse> {
    const worker = new Worker(this.workerPath);
    this.workers.add(worker);

    return new Promise<WorkerResponse>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        finish(() => reject(new Error('Quicktype generation exceeded the 60 second time limit.')));
      }, 60_000);
      const finish = (callback: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        this.workers.delete(worker);
        void worker.terminate();
        callback();
      };

      worker.once('message', (response: WorkerResponse) => {
        finish(() => {
          if (response.ok) {
            resolve(response);
          } else {
            reject(new Error(response.error || 'Quicktype generation failed.'));
          }
        });
      });
      worker.once('error', (error: Error) => finish(() => reject(error)));
      worker.once('exit', (code: number) => {
        if (code !== 0) {
          finish(() => reject(new Error(`Quicktype worker exited with code ${code}.`)));
        } else {
          finish(() => reject(new Error('Quicktype worker exited without a result.')));
        }
      });
      worker.postMessage(request);
    });
  }
}
