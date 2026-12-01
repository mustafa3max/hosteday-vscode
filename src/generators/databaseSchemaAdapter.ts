import { IdeColumnSchema, IdeTableRelation, IdeTableSchema } from '../types/hosteday';

export interface EditableTableField {
  readonly type: string;
  readonly nullable: boolean;
  readonly sqlType?: string;
  readonly primary?: boolean;
  readonly autoIncrement?: boolean;
  readonly optional?: boolean;
}

export type EditableTableFields = Record<string, EditableTableField>;

export type DatabaseExtractionMode = 'structure' | 'index' | 'show';

interface JsonSchema {
  readonly [key: string]: unknown;
}

const JSON_SCHEMA_DRAFT = 'http://json-schema.org/draft-07/schema#';

export function createEditableTableFields(table: IdeTableSchema): string {
  const fields: EditableTableFields = {};
  for (const column of table.columns) {
    const sqlType = (column.data_type || column.type || 'string').trim();
    fields[column.name] = {
      type: normalizeSqlType(sqlType),
      nullable: column.nullable === true,
      sqlType,
      ...(column.primary || column.is_primary ? { primary: true } : {}),
      ...(column.auto_increment ? { autoIncrement: true } : {}),
    };
  }
  return JSON.stringify(fields, null, 2);
}

export function createDatabaseResponseJson(
  fields: EditableTableFields,
  mode: Exclude<DatabaseExtractionMode, 'structure'>
): string {
  const record = Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [name, sampleValue(field)])
  );
  const response =
    mode === 'show'
      ? { success: true, message: null, data: record }
      : {
          success: true,
          message: null,
          data: {
            current_page: 1,
            current_page_url: '',
            data: [record],
            first_page_url: '',
            from: 1,
            next_page_url: null,
            path: '',
            per_page: 15,
            prev_page_url: null,
            to: 1,
          },
        };
  return JSON.stringify(response, null, 2);
}

export function parseEditableTableFields(value: string): EditableTableFields {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid field definition JSON: ${detail}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Field definitions must be a JSON object keyed by column name.');
  }

  const fields: EditableTableFields = {};
  for (const [name, descriptor] of Object.entries(parsed)) {
    if (!name.trim() || !descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
      throw new Error(`Field "${name}" must contain a field definition object.`);
    }
    const item = descriptor as Record<string, unknown>;
    if (typeof item.type !== 'string' || !item.type.trim()) {
      throw new Error(`Field "${name}" must define a non-empty "type".`);
    }
    if (typeof item.nullable !== 'boolean') {
      throw new Error(`Field "${name}" must define "nullable" as true or false.`);
    }
    for (const key of ['primary', 'autoIncrement', 'optional'] as const) {
      if (item[key] !== undefined && typeof item[key] !== 'boolean') {
        throw new Error(`Field "${name}" has an invalid "${key}" flag.`);
      }
    }
    fields[name] = {
      type: item.type.trim(),
      nullable: item.nullable,
      ...(typeof item.sqlType === 'string' ? { sqlType: item.sqlType } : {}),
      ...(typeof item.primary === 'boolean' ? { primary: item.primary } : {}),
      ...(typeof item.autoIncrement === 'boolean'
        ? { autoIncrement: item.autoIncrement }
        : {}),
      ...(typeof item.optional === 'boolean' ? { optional: item.optional } : {}),
    };
  }
  if (Object.keys(fields).length === 0) {
    throw new Error('Select a table with at least one field before generating models.');
  }
  return fields;
}

export function createDatabaseJsonSchema(
  rootTable: IdeTableSchema,
  rootModelName: string,
  rootFields: EditableTableFields,
  allTables: readonly IdeTableSchema[],
  fieldsByTable: ReadonlyMap<string, EditableTableFields>,
  includeRelationships: boolean,
  useNullableTypes: boolean
): JsonSchema {
  const tableByName = new Map(
    allTables.map((table) => [table.name.toLowerCase(), table])
  );
  const modelNames = new Map(
    allTables.map((table) => [
      table.name.toLowerCase(),
      table.name.toLowerCase() === rootTable.name.toLowerCase()
        ? rootModelName
        : toModelName(table.name),
    ])
  );
  const definitions: Record<string, JsonSchema> = {};
  const requiredTables = new Map<string, IdeTableSchema>();
  const addTableAndRelations = (table: IdeTableSchema): void => {
    const tableKey = table.name.toLowerCase();
    if (requiredTables.has(tableKey)) {
      return;
    }
    requiredTables.set(tableKey, table);
    if (!includeRelationships) {
      return;
    }
    for (const relation of getTableRelationships(table)) {
      const related = tableByName.get(relation.targetTable.toLowerCase());
      if (related) {
        addTableAndRelations(related);
      }
    }
  };
  addTableAndRelations(rootTable);

  for (const table of requiredTables.values()) {
    const tableKey = table.name.toLowerCase();
    const modelName = modelNames.get(tableKey) ?? toModelName(table.name);
    const fields =
      tableKey === rootTable.name.toLowerCase()
        ? rootFields
        : fieldsByTable.get(tableKey) ?? parseEditableTableFields(createEditableTableFields(table));
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];

    for (const [fieldName, field] of Object.entries(fields)) {
      properties[fieldName] = fieldToJsonSchema(field, useNullableTypes);
      if (!field.optional) {
        required.push(fieldName);
      }
    }
    if (includeRelationships) {
      for (const relation of getTableRelationships(table)) {
        const targetKey = relation.targetTable.toLowerCase();
        const relatedModel = modelNames.get(targetKey);
        if (!relatedModel || !requiredTables.has(targetKey)) {
          continue;
        }
        const reference = { $ref: `#/definitions/${escapeJsonPointer(relatedModel)}` };
        properties[relation.propertyName] = relation.many
          ? { type: 'array', items: reference }
          : reference;
      }
    }
    definitions[modelName] = {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    };
  }

  return {
    $schema: JSON_SCHEMA_DRAFT,
    $ref: `#/definitions/${escapeJsonPointer(rootModelName)}`,
    definitions,
  };
}

export interface SelectedDatabaseModel {
  readonly table: IdeTableSchema;
  readonly modelName: string;
  readonly fields: EditableTableFields;
}

export function createDatabaseJsonSchemaForTables(
  selectedModels: readonly SelectedDatabaseModel[],
  allTables: readonly IdeTableSchema[],
  fieldsByTable: ReadonlyMap<string, EditableTableFields>,
  includeRelationships: boolean,
  useNullableTypes: boolean
): JsonSchema {
  if (selectedModels.length === 0) {
    throw new Error('Select at least one database table before generating models.');
  }
  const tableByName = new Map(
    allTables.map((table) => [table.name.toLowerCase(), table])
  );
  const modelNames = new Map<string, string>();
  const usedNames = new Set<string>();
  for (const model of selectedModels) {
    const tableKey = model.table.name.toLowerCase();
    if (!tableByName.has(tableKey)) {
      throw new Error(`Table "${model.table.name}" is not part of the current environment.`);
    }
    if (usedNames.has(model.modelName)) {
      throw new Error(`Duplicate model name "${model.modelName}".`);
    }
    usedNames.add(model.modelName);
    modelNames.set(tableKey, model.modelName);
  }
  for (const table of allTables) {
    const tableKey = table.name.toLowerCase();
    if (modelNames.has(tableKey)) {
      continue;
    }
    const baseName = toModelName(table.name);
    let modelName = baseName;
    let suffix = 2;
    while (usedNames.has(modelName)) {
      modelName = `${baseName}${suffix++}`;
    }
    usedNames.add(modelName);
    modelNames.set(tableKey, modelName);
  }

  const selectedFields = new Map(
    selectedModels.map((model) => [model.table.name.toLowerCase(), model.fields])
  );
  const includedTables = new Map<string, IdeTableSchema>();
  const addTableAndRelations = (table: IdeTableSchema): void => {
    const tableKey = table.name.toLowerCase();
    if (includedTables.has(tableKey)) {
      return;
    }
    includedTables.set(tableKey, table);
    if (!includeRelationships) {
      return;
    }
    for (const relation of getTableRelationships(table)) {
      const related = tableByName.get(relation.targetTable.toLowerCase());
      if (related) {
        addTableAndRelations(related);
      }
    }
  };
  for (const model of selectedModels) {
    addTableAndRelations(model.table);
  }

  const definitions: Record<string, JsonSchema> = {};
  for (const table of includedTables.values()) {
    const tableKey = table.name.toLowerCase();
    const modelName = modelNames.get(tableKey);
    if (!modelName) {
      throw new Error(`Could not resolve a generated model name for "${table.name}".`);
    }
    const fields =
      selectedFields.get(tableKey) ??
      fieldsByTable.get(tableKey) ??
      parseEditableTableFields(createEditableTableFields(table));
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];

    for (const [fieldName, field] of Object.entries(fields)) {
      properties[fieldName] = fieldToJsonSchema(field, useNullableTypes);
      if (!field.optional) {
        required.push(fieldName);
      }
    }
    if (includeRelationships) {
      for (const relation of getTableRelationships(table)) {
        const targetKey = relation.targetTable.toLowerCase();
        const relatedModel = modelNames.get(targetKey);
        if (
          !relatedModel ||
          !includedTables.has(targetKey) ||
          Object.prototype.hasOwnProperty.call(properties, relation.propertyName)
        ) {
          continue;
        }
        const reference = { $ref: `#/definitions/${escapeJsonPointer(relatedModel)}` };
        properties[relation.propertyName] = relation.many
          ? { type: 'array', items: reference }
          : reference;
      }
    }
    definitions[modelName] = {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    };
  }

  return {
    $schema: JSON_SCHEMA_DRAFT,
    definitions,
  };
}

export function createDatabaseResponseJsonSchemaForTables(
  selectedModels: readonly SelectedDatabaseModel[],
  allTables: readonly IdeTableSchema[],
  fieldsByTable: ReadonlyMap<string, EditableTableFields>,
  mode: Exclude<DatabaseExtractionMode, 'structure'>,
  responseJsonByTable: ReadonlyMap<string, string>,
  includeRelationships: boolean,
  useNullableTypes: boolean
): JsonSchema {
  if (selectedModels.length === 0) {
    throw new Error('Select at least one database table before generating models.');
  }

  const selectedTableNames = new Set(
    selectedModels.map((model) => model.table.name.toLowerCase())
  );
  const usedNames = new Set(
    allTables
      .filter((table) => !selectedTableNames.has(table.name.toLowerCase()))
      .map((table) => toModelName(table.name))
  );
  const responseModels = selectedModels.map((model, index) => {
    const responseBase =
      index === 0
        ? model.modelName
        : `${toModelName(model.table.name)}${mode === 'index' ? 'Index' : 'Show'}Response`;
    const responseName = uniqueModelName(responseBase, usedNames);
    usedNames.add(responseName);
    const recordName = uniqueModelName(`${responseName}Record`, usedNames);
    usedNames.add(recordName);

    const responseJson = responseJsonByTable.get(model.table.name.toLowerCase());
    const rows = getResponseRecords(
      mode,
      responseJson ?? createDatabaseResponseJson(model.fields, mode)
    );
    const fields = fieldsFromResponseRecords(rows, model.fields);
    return {
      ...model,
      modelName: recordName,
      fields,
      responseName,
      recordName,
      responseRows: rows,
    };
  });
  const responseFieldsByTable = new Map(fieldsByTable);
  for (const model of responseModels) {
    responseFieldsByTable.set(model.table.name.toLowerCase(), model.fields);
  }

  const schema = createDatabaseJsonSchemaForTables(
    responseModels,
    allTables,
    responseFieldsByTable,
    includeRelationships,
    useNullableTypes
  );
  const definitions = schema.definitions as Record<string, JsonSchema>;
  for (const model of responseModels) {
    const recordDefinition = definitions[model.recordName] as {
      properties: Record<string, JsonSchema>;
    };
    for (const [fieldName, field] of Object.entries(model.fields)) {
      const fieldType = normalizeSqlType(field.type);
      if (fieldType !== 'object' && fieldType !== 'array') {
        continue;
      }
      const samples = model.responseRows
        .map((row) => row[fieldName])
        .filter((value) => value !== undefined);
      if (samples.length > 0) {
        recordDefinition.properties[fieldName] = nestedFieldSchema(
          samples,
          fieldType,
          field.nullable && useNullableTypes
        );
      }
    }

    const recordReference = {
      $ref: `#/definitions/${escapeJsonPointer(model.recordName)}`,
    };
    if (mode === 'show') {
      definitions[model.responseName] = {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          message: { type: ['string', 'null'] },
          data: recordReference,
        },
        required: ['success', 'message', 'data'],
        additionalProperties: false,
      };
      continue;
    }

    const paginationName = uniqueModelName(
      `${model.responseName}Pagination`,
      new Set(Object.keys(definitions))
    );
    definitions[paginationName] = {
      type: 'object',
      properties: {
        current_page: { type: 'integer' },
        current_page_url: { type: 'string' },
        data: { type: 'array', items: recordReference },
        first_page_url: { type: 'string' },
        from: { type: ['integer', 'null'] },
        next_page_url: { type: ['string', 'null'] },
        path: { type: 'string' },
        per_page: { type: 'integer' },
        prev_page_url: { type: ['string', 'null'] },
        to: { type: ['integer', 'null'] },
      },
      required: [
        'current_page',
        'current_page_url',
        'data',
        'first_page_url',
        'from',
        'next_page_url',
        'path',
        'per_page',
        'prev_page_url',
        'to',
      ],
      additionalProperties: false,
    };
    definitions[model.responseName] = {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        message: { type: ['string', 'null'] },
        data: { $ref: `#/definitions/${escapeJsonPointer(paginationName)}` },
      },
      required: ['success', 'message', 'data'],
      additionalProperties: false,
    };
  }

  return {
    ...schema,
    $ref: `#/definitions/${escapeJsonPointer(responseModels[0].responseName)}`,
  };
}

export function toModelName(value: string): string {
  const parts = value.match(/[A-Za-z0-9]+/g) ?? [];
  const name = parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  const safeName = name || 'Model';
  return /^[A-Za-z_]/.test(safeName) ? safeName : `Model${safeName}`;
}

function getResponseRecords(
  mode: Exclude<DatabaseExtractionMode, 'structure'>,
  value: string
): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${mode} response JSON: ${detail}`);
  }
  if (!isJsonObject(parsed)) {
    throw new Error(`${mode} response JSON must be an object.`);
  }
  requireExactKeys(parsed, ['success', 'message', 'data'], `${mode} response`);
  if (typeof parsed.success !== 'boolean') {
    throw new Error(`${mode} response JSON must include a boolean "success".`);
  }
  if (parsed.message !== null && typeof parsed.message !== 'string') {
    throw new Error(`${mode} response JSON must include a string or null "message".`);
  }
  if (mode === 'show') {
    if (!isJsonObject(parsed.data)) {
      throw new Error('Show response JSON must include a record object in "data".');
    }
    return [parsed.data];
  }

  if (!isJsonObject(parsed.data)) {
    throw new Error('Index response JSON must include a pagination object in "data".');
  }
  const pagination = parsed.data;
  const requiredKeys = [
    'current_page',
    'current_page_url',
    'data',
    'first_page_url',
    'from',
    'next_page_url',
    'path',
    'per_page',
    'prev_page_url',
    'to',
  ];
  requireExactKeys(pagination, requiredKeys, 'Index pagination');
  if (!Array.isArray(pagination.data)) {
    throw new Error('Index response JSON must include a records array in "data.data".');
  }
  for (const key of ['current_page', 'per_page']) {
    if (!Number.isInteger(pagination[key])) {
      throw new Error(`Index pagination field "${key}" must be an integer.`);
    }
  }
  for (const key of ['from', 'to']) {
    if (pagination[key] !== null && !Number.isInteger(pagination[key])) {
      throw new Error(`Index pagination field "${key}" must be an integer or null.`);
    }
  }
  for (const key of ['current_page_url', 'first_page_url', 'path']) {
    if (typeof pagination[key] !== 'string') {
      throw new Error(`Index pagination field "${key}" must be a string.`);
    }
  }
  for (const key of ['next_page_url', 'prev_page_url']) {
    if (pagination[key] !== null && typeof pagination[key] !== 'string') {
      throw new Error(`Index pagination field "${key}" must be a string or null.`);
    }
  }
  if (!pagination.data.every(isJsonObject)) {
    throw new Error('Every item in "data.data" must be a record object.');
  }
  return pagination.data;
}

function requireExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
  label: string
): void {
  const expected = new Set(expectedKeys);
  const missing = expectedKeys.find((key) => !Object.prototype.hasOwnProperty.call(value, key));
  if (missing) {
    throw new Error(`${label} JSON is missing field "${missing}".`);
  }
  const extra = Object.keys(value).find((key) => !expected.has(key));
  if (extra) {
    throw new Error(`${label} JSON contains unsupported field "${extra}".`);
  }
}

function fieldsFromResponseRecords(
  rows: readonly Record<string, unknown>[],
  existingFields: EditableTableFields
): EditableTableFields {
  const names = new Set(rows.flatMap((row) => Object.keys(row)));
  if (names.size === 0) {
    return existingFields;
  }
  const fields: EditableTableFields = {};
  for (const name of names) {
    const existing = existingFields[name];
    if (existing) {
      fields[name] = existing;
      continue;
    }
    const sample = rows.find((row) => Object.prototype.hasOwnProperty.call(row, name))?.[name];
    fields[name] = fieldFromSample(sample);
  }
  return fields;
}

function fieldFromSample(value: unknown): EditableTableField {
  if (value === null) {
    return { type: 'string', nullable: true };
  }
  if (typeof value === 'string') {
    return { type: 'string', nullable: false };
  }
  if (typeof value === 'boolean') {
    return { type: 'boolean', nullable: false };
  }
  if (typeof value === 'number') {
    return { type: Number.isInteger(value) ? 'integer' : 'number', nullable: false };
  }
  if (Array.isArray(value)) {
    return { type: 'array', nullable: false };
  }
  return { type: 'object', nullable: false };
}

function nestedFieldSchema(
  samples: readonly unknown[],
  expectedType: 'object' | 'array',
  nullable: boolean
): JsonSchema {
  const nonNullSamples = samples.filter((sample) => sample !== null);
  let properties: Record<string, JsonSchema> | undefined;
  let items: JsonSchema | undefined;
  if (expectedType === 'object') {
    const objects = nonNullSamples.filter(isJsonObject);
    const propertyNames = new Set(objects.flatMap((object) => Object.keys(object)));
    properties = {};
    for (const name of propertyNames) {
      properties[name] = inferSchemaFromSamples(
        objects
          .filter((object) => Object.prototype.hasOwnProperty.call(object, name))
          .map((object) => object[name])
      );
    }
    const required = Array.from(propertyNames).filter((name) =>
      objects.every((object) => Object.prototype.hasOwnProperty.call(object, name))
    );
    return {
      type: nullable ? ['object', 'null'] : 'object',
      properties,
      required,
      additionalProperties: false,
    };
  }

  const arraySamples = nonNullSamples.filter(Array.isArray);
  const values = arraySamples.flatMap((sample) => sample);
  items = values.length > 0 ? inferSchemaFromSamples(values) : {};
  return {
    type: nullable ? ['array', 'null'] : 'array',
    items,
  };
}

function inferSchemaFromSamples(samples: readonly unknown[]): JsonSchema {
  const hasNull = samples.includes(null);
  const values = samples.filter((sample) => sample !== null);
  if (values.length === 0) {
    return { type: ['string', 'null'] };
  }
  if (values.every(isJsonObject)) {
    const names = new Set(values.flatMap((value) => Object.keys(value)));
    const properties: Record<string, JsonSchema> = {};
    for (const name of names) {
      properties[name] = inferSchemaFromSamples(
        values
          .filter((value) => Object.prototype.hasOwnProperty.call(value, name))
          .map((value) => value[name])
      );
    }
    const required = Array.from(names).filter((name) =>
      values.every((value) => Object.prototype.hasOwnProperty.call(value, name))
    );
    return {
      type: hasNull ? ['object', 'null'] : 'object',
      properties,
      required,
      additionalProperties: false,
    };
  }
  if (values.every(Array.isArray)) {
    const items = values.flatMap((value) => value);
    return {
      type: hasNull ? ['array', 'null'] : 'array',
      items: items.length > 0 ? inferSchemaFromSamples(items) : {},
    };
  }

  const types = Array.from(
    new Set(
      values.map((value) =>
        typeof value === 'number'
          ? Number.isInteger(value)
            ? 'integer'
            : 'number'
          : typeof value
      )
    )
  );
  const typeNames = hasNull ? [...types, 'null'] : types;
  return { type: typeNames.length === 1 ? typeNames[0] : typeNames };
}

function sampleValue(field: EditableTableField): unknown {
  if (field.nullable) {
    return null;
  }
  switch (normalizeSqlType(field.type)) {
    case 'integer':
    case 'number':
      return 1;
    case 'boolean':
      return true;
    case 'array':
      return [];
    case 'object':
      return {};
    default:
      return '';
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uniqueModelName(baseName: string, usedNames: ReadonlySet<string>): string {
  let name = baseName;
  let suffix = 2;
  while (usedNames.has(name)) {
    name = `${baseName}${suffix++}`;
  }
  return name;
}

function normalizeSqlType(sqlType: string): string {
  const type = sqlType.toLowerCase();
  if (/^(array|list)\b/.test(type)) {
    return 'array';
  }
  if (/^(object|map|record)\b/.test(type)) {
    return 'object';
  }
  if (/^(string|text|char|varchar|uuid|enum|set)\b/.test(type)) {
    return 'string';
  }
  if (/^(boolean|bool)\b/.test(type)) {
    return 'boolean';
  }
  if (/^(tinyint\s*\(\s*1\s*\)|bool|boolean)$/.test(type)) {
    return 'boolean';
  }
  if (/\b(int|integer|bigint|smallint|mediumint|serial|year)\b/.test(type)) {
    return 'integer';
  }
  if (/\b(decimal|numeric|float|double|real)\b/.test(type)) {
    return 'number';
  }
  if (/\b(datetime|timestamp)\b/.test(type)) {
    return 'datetime';
  }
  if (/^date\b/.test(type)) {
    return 'date';
  }
  if (/^time\b/.test(type)) {
    return 'time';
  }
  if (/\b(json|jsonb)\b/.test(type)) {
    return 'object';
  }
  return 'string';
}

function fieldToJsonSchema(
  field: EditableTableField,
  useNullableTypes: boolean
): JsonSchema {
  const normalizedType = normalizeSqlType(field.type);
  const type =
    normalizedType === 'date' ||
    normalizedType === 'datetime' ||
    normalizedType === 'time'
      ? 'string'
      : normalizedType;
  const schema: Record<string, unknown> = {
    type:
      useNullableTypes && field.nullable
        ? [type, 'null']
        : type,
  };
  if (normalizedType === 'date') {
    schema.format = 'date';
  } else if (normalizedType === 'datetime') {
    schema.format = 'date-time';
  } else if (normalizedType === 'time') {
    schema.format = 'time';
  } else if (normalizedType === 'object') {
    schema.additionalProperties = true;
  } else if (normalizedType === 'array') {
    schema.items = {};
  }
  return schema;
}

interface TableRelationship {
  readonly propertyName: string;
  readonly targetTable: string;
  readonly many: boolean;
}

function getTableRelationships(table: IdeTableSchema): TableRelationship[] {
  const relations: TableRelationship[] = [];
  for (const relation of table.relations ?? []) {
    const targetTable = getRelationTarget(relation);
    if (!targetTable) {
      continue;
    }
    const relationType = `${relation.type ?? ''} ${relation.relation_type ?? ''} ${relation.cardinality ?? ''}`.toLowerCase();
    relations.push({
      propertyName: relation.name || toPropertyName(targetTable),
      targetTable,
      many: /\b(many|hasmany|one.?to.?many|array|collection)\b/.test(relationType),
    });
  }
  for (const column of table.columns) {
    const targetTable = getColumnTarget(column);
    if (targetTable) {
      relations.push({
        propertyName: toPropertyName(targetTable),
        targetTable,
        many: false,
      });
    }
  }
  return relations;
}

function getRelationTarget(relation: IdeTableRelation): string {
  return (
    relation.related_table ??
    relation.referenced_table ??
    relation.target_table ??
    relation.table ??
    ''
  ).trim();
}

function getColumnTarget(column: IdeColumnSchema): string {
  const reference = column.references;
  if (typeof reference === 'string') {
    return reference.trim().split(/[.(]/)[0] ?? '';
  }
  if (reference && typeof reference === 'object') {
    const table = reference.table ?? reference.referenced_table ?? reference.target_table;
    if (typeof table === 'string') {
      return table.trim();
    }
  }
  return (column.referenced_table ?? column.foreign_table ?? '').trim();
}

function toPropertyName(tableName: string): string {
  const modelName = toModelName(tableName);
  return modelName.charAt(0).toLowerCase() + modelName.slice(1);
}

function escapeJsonPointer(value: string): string {
  return value.replace(/~/g, '~0').replace(/\//g, '~1');
}
