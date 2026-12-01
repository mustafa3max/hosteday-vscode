import {
  defaultTargetLanguages,
  getTargetLanguage,
  InputData,
  JSONSchemaInput,
  jsonInputForTargetLanguage,
  quicktypeMultiFile,
} from 'quicktype-core';
import { MAX_QUICKTYPE_INPUT_BYTES } from './quicktypeLimits';

export interface QuicktypeRendererOption {
  readonly name: string;
  readonly key: string;
  readonly type: string;
  readonly defaultValue: string | boolean | number | null;
  readonly choices: readonly string[];
}

export interface QuicktypeLanguage {
  readonly name: string;
  readonly displayName: string;
  readonly extension: string;
  readonly options: readonly QuicktypeRendererOption[];
}

export interface QuicktypeGenerationOptions {
  readonly architecture?: string;
  readonly immutable?: boolean;
  readonly separateFiles?: boolean;
  readonly propertyNaming?: string;
  readonly namespace?: string;
  readonly nullableTypes?: boolean;
  readonly includeRelationships?: boolean;
}

export interface GeneratedQuicktypeFile {
  readonly name: string;
  readonly content: string;
}

interface QuicktypeSchemaSource {
  readonly name: string;
  readonly schema: string;
}

const MAX_QUICKTYPE_OUTPUT_BYTES = 5 * 1024 * 1024;

export function getQuicktypeLanguages(): QuicktypeLanguage[] {
  const priority = [
    'dart',
    'php',
    'typescript',
    'javascript',
    'python',
    'java',
    'kotlin',
    'cs',
    'go',
    'swift',
    'rust',
  ];
  return defaultTargetLanguages
    .map((language) => ({
      name: language.name,
      displayName: language.displayName,
      extension: language.extension,
      options: getTargetLanguage(language.name).optionDefinitions.map((option) => ({
        name: option.name,
        key: toRendererOptionKey(option.name),
        type: option.optionType,
        defaultValue:
          typeof option.defaultValue === 'string' ||
          typeof option.defaultValue === 'boolean' ||
          typeof option.defaultValue === 'number'
            ? option.defaultValue
            : null,
        choices: Object.keys(
          option.values && typeof option.values === 'object'
            ? option.values
            : {}
        ),
      })),
    }))
    .sort((left, right) => {
      const leftIndex = priority.indexOf(left.name);
      const rightIndex = priority.indexOf(right.name);
      const leftRank = leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex;
      const rightRank = rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex;
      return leftRank - rightRank || left.displayName.localeCompare(right.displayName);
    });
}

export async function generateQuicktypeFiles(
  jsonText: string,
  modelName: string,
  languageName: string,
  options: QuicktypeGenerationOptions = {}
): Promise<GeneratedQuicktypeFile[]> {
  if (Buffer.byteLength(jsonText, 'utf8') > MAX_QUICKTYPE_INPUT_BYTES) {
    throw new Error('JSON input is larger than the 1 MiB limit.');
  }
  validateModelName(modelName);

  let value: unknown;
  try {
    value = JSON.parse(jsonText) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON: ${detail}`);
  }
  if (value === null || typeof value !== 'object') {
    throw new Error('The JSON root must be an object or an array.');
  }

  const target = findTargetLanguage(languageName);
  const input = jsonInputForTargetLanguage(target);
  await input.addSource({
    name: modelName,
    samples: [JSON.stringify(value)],
  });
  const inputData = new InputData();
  inputData.addInput(input);
  return renderQuicktypeFiles(inputData, modelName, languageName, options);
}

export async function generateQuicktypeFilesFromSchemas(
  schemas: readonly QuicktypeSchemaSource[],
  languageName: string,
  options: QuicktypeGenerationOptions = {}
): Promise<GeneratedQuicktypeFile[]> {
  if (schemas.length === 0) {
    throw new Error('Select at least one database table before generating models.');
  }
  const input = new JSONSchemaInput(undefined);
  const definitions: Record<string, unknown> = {};
  for (const source of schemas) {
    if (Buffer.byteLength(source.schema, 'utf8') > MAX_QUICKTYPE_INPUT_BYTES) {
      throw new Error(`The JSON Schema for "${source.name}" is larger than the 1 MiB limit.`);
    }
    let parsedSchema: unknown;
    try {
      parsedSchema = JSON.parse(source.schema) as unknown;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid generated JSON Schema: ${detail}`);
    }
    if (!parsedSchema || typeof parsedSchema !== 'object' || Array.isArray(parsedSchema)) {
      throw new Error(`Generated JSON Schema for "${source.name}" must be an object.`);
    }
    const sourceDefinitions = (parsedSchema as Record<string, unknown>).definitions;
    if (!sourceDefinitions || typeof sourceDefinitions !== 'object' || Array.isArray(sourceDefinitions)) {
      throw new Error(`Generated JSON Schema for "${source.name}" must include model definitions.`);
    }
    for (const [name, definition] of Object.entries(sourceDefinitions)) {
      const existing = definitions[name];
      if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(definition)) {
        throw new Error(`Conflicting JSON Schema definitions for model "${name}".`);
      }
      definitions[name] = definition;
    }
  }
  const modelName = schemas[0].name;
  validateModelName(modelName);
  await input.addSource({
    name: modelName,
    schema: JSON.stringify({
      $schema: 'http://json-schema.org/draft-07/schema#',
      definitions,
    }),
    uris: [`https://hosteday.invalid/${modelName}.json#/definitions/`],
  });
  const inputData = new InputData();
  inputData.addInput(input);
  return renderQuicktypeFiles(inputData, modelName, languageName, options);
}

function findTargetLanguage(languageName: string) {
  const language = defaultTargetLanguages.find(
    (candidate) => candidate.name === languageName
  );
  if (!language) {
    throw new Error(`Unsupported Quicktype language: ${languageName}.`);
  }
  return getTargetLanguage(language.name);
}

async function renderQuicktypeFiles(
  inputData: InputData,
  modelName: string,
  languageName: string,
  options: QuicktypeGenerationOptions
): Promise<GeneratedQuicktypeFile[]> {
  const target = findTargetLanguage(languageName);
  const outputExtension = target.name === 'schema' ? 'schema.json' : target.extension;
  const rendered = await quicktypeMultiFile({
    inputData,
    lang: target,
    outputFilename: `${modelName}.${outputExtension}`,
    alphabetizeProperties: true,
    rendererOptions: createRendererOptions(target, options),
  });

  const files: GeneratedQuicktypeFile[] = [];
  let totalBytes = 0;
  for (const [fileName, result] of rendered) {
    if (
      !fileName ||
      fileName === '.' ||
      fileName === '..' ||
      fileName !== fileName.split(/[\\/]/).pop()
    ) {
      throw new Error(`Quicktype returned an unsafe output filename: ${fileName}`);
    }
    const content = result.lines.join('\n');
    totalBytes += Buffer.byteLength(content, 'utf8');
    if (totalBytes > MAX_QUICKTYPE_OUTPUT_BYTES) {
      throw new Error('Generated output is larger than the 5 MiB limit.');
    }
    files.push({ name: fileName, content });
  }

  if (files.length === 0) {
    throw new Error('Quicktype did not produce any model files.');
  }
  return files;
}

function createRendererOptions(
  target: ReturnType<typeof getTargetLanguage>,
  options: QuicktypeGenerationOptions
): Record<string, string | boolean | number> {
  const definitions = target.optionDefinitions;
  const byName = new Map(definitions.map((definition) => [definition.name, definition]));
  const rendererOptions: Record<string, string | boolean | number> = {};

  if (options.architecture === 'plain') {
    const justTypes = byName.get('just-types');
    const framework = byName.get('framework');
    const features = byName.get('features');
    if (justTypes?.optionType === 'boolean') {
      rendererOptions[toRendererOptionKey(justTypes.name)] = true;
    } else if (framework?.values && 'just-types' in framework.values) {
      rendererOptions[toRendererOptionKey(framework.name)] = 'just-types';
    } else if (features?.values && 'just-types' in features.values) {
      rendererOptions[toRendererOptionKey(features.name)] = 'just-types';
    } else {
      throw new Error(`Plain model output is not supported for ${target.displayName}.`);
    }
  } else if (options.architecture && options.architecture.startsWith('framework:')) {
    const framework = byName.get('framework');
    const frameworkValue = options.architecture.slice('framework:'.length);
    if (!framework?.values || !(frameworkValue in framework.values)) {
      throw new Error(`The selected model architecture is not supported for ${target.displayName}.`);
    }
    rendererOptions[toRendererOptionKey(framework.name)] = frameworkValue;
  } else if (options.architecture && options.architecture !== 'default') {
    throw new Error(`The selected model architecture is not supported for ${target.displayName}.`);
  }

  const immutableOption =
    byName.get('final-props') ??
    byName.get('readonly') ??
    byName.get('mutable-properties');
  if (options.immutable && !immutableOption) {
    throw new Error(`Immutable models are not supported for ${target.displayName}.`);
  }
  if (immutableOption && options.immutable !== undefined) {
    rendererOptions[toRendererOptionKey(immutableOption.name)] =
      immutableOption.name === 'mutable-properties'
        ? !options.immutable
        : options.immutable;
  }

  if (options.separateFiles) {
    const separateFilesOption = byName.get('multi-file-output');
    if (!separateFilesOption || separateFilesOption.optionType !== 'boolean') {
      throw new Error(`Separate model files are not supported for ${target.displayName}.`);
    }
    rendererOptions[toRendererOptionKey(separateFilesOption.name)] = true;
  }

  if (options.propertyNaming && options.propertyNaming !== 'default') {
    const acronymStyle = byName.get('acronym-style');
    const nicePropertyNames = byName.get('nice-property-names');
    const keepPropertyName = byName.get('keep-property-name');
    if (acronymStyle?.values && options.propertyNaming in acronymStyle.values) {
      rendererOptions[toRendererOptionKey(acronymStyle.name)] = options.propertyNaming;
    } else if (nicePropertyNames?.optionType === 'boolean') {
      rendererOptions[toRendererOptionKey(nicePropertyNames.name)] =
        options.propertyNaming === 'idiomatic';
    } else if (keepPropertyName?.optionType === 'boolean') {
      rendererOptions[toRendererOptionKey(keepPropertyName.name)] =
        options.propertyNaming === 'original';
    } else {
      throw new Error(`Property naming options are not supported for ${target.displayName}.`);
    }
  }

  if (options.namespace?.trim()) {
    const namespaceOption = byName.get('package') ?? byName.get('namespace');
    if (!namespaceOption || namespaceOption.optionType !== 'string') {
      throw new Error(`Package or namespace names are not supported for ${target.displayName}.`);
    }
    rendererOptions[toRendererOptionKey(namespaceOption.name)] = options.namespace.trim();
  }

  return rendererOptions;
}

function validateModelName(modelName: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(modelName)) {
    throw new Error('Model Name must start with a letter or underscore and contain only letters, numbers, or underscores.');
  }
}

function toRendererOptionKey(cliName: string): string {
  return cliName.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}
