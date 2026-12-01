import { IdeEnvironment } from '../types/hosteday';

export type ModelGeneratorSource = 'database' | 'json' | 'api';

export interface ModelGeneratorLaunchOptions {
  readonly environment: IdeEnvironment;
  readonly source?: ModelGeneratorSource;
  readonly initialJson?: string;
}
