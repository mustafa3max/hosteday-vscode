import { describe, expect, it } from 'vitest';
import {
  createDatabaseResponseJson,
  createDatabaseResponseJsonSchemaForTables,
  createDatabaseJsonSchema,
  createDatabaseJsonSchemaForTables,
  createEditableTableFields,
  parseEditableTableFields,
} from '../src/generators/databaseSchemaAdapter';
import {
  generateQuicktypeFilesFromSchemas,
  getQuicktypeLanguages,
} from '../src/generators/quicktypeEngine';
import { IdeTableSchema } from '../src/types/hosteday';

const users: IdeTableSchema = {
  name: 'users',
  columns: [
    { name: 'id', type: 'bigint unsigned', nullable: false, primary: true },
    { name: 'name', type: 'varchar(120)', nullable: false },
    { name: 'email', type: 'varchar(255)', nullable: true },
    { name: 'created_at', type: 'datetime', nullable: true },
  ],
  relations: [
    {
      name: 'posts',
      type: 'hasMany',
      related_table: 'posts',
    },
  ],
};

const posts: IdeTableSchema = {
  name: 'posts',
  columns: [
    { name: 'id', type: 'integer', nullable: false },
    { name: 'user_id', type: 'integer', nullable: false },
  ],
  relations: [
    {
      name: 'user',
      type: 'belongsTo',
      related_table: 'users',
    },
  ],
};

describe('Database schema adapter', () => {
  it('creates editable JSON field definitions from real SQL schema', () => {
    const fields = JSON.parse(createEditableTableFields(users)) as Record<
      string,
      Record<string, unknown>
    >;

    expect(fields.id).toMatchObject({
      type: 'integer',
      nullable: false,
      sqlType: 'bigint unsigned',
      primary: true,
    });
    expect(fields.name).toMatchObject({ type: 'string', nullable: false });
    expect(fields.email).toMatchObject({ type: 'string', nullable: true });
    expect(fields.created_at).toMatchObject({ type: 'datetime', nullable: true });
  });

  it('preserves SQL types, nullable fields, and selected relationships in JSON Schema', () => {
    const fields = parseEditableTableFields(createEditableTableFields(users));
    const schema = createDatabaseJsonSchema(
      users,
      'User',
      fields,
      [users, posts],
      new Map(),
      true,
      true
    ) as {
      $ref: string;
      definitions: Record<string, { properties: Record<string, unknown>; required: string[] }>;
    };

    expect(schema.$ref).toBe('#/definitions/User');
    expect(schema.definitions.User.properties.id).toMatchObject({ type: 'integer' });
    expect(schema.definitions.User.properties.email).toMatchObject({
      type: ['string', 'null'],
    });
    expect(schema.definitions.User.properties.created_at).toMatchObject({
      type: ['string', 'null'],
      format: 'date-time',
    });
    expect(schema.definitions.User.required).toContain('email');
    expect(schema.definitions.User.properties.posts).toMatchObject({
      type: 'array',
      items: { $ref: '#/definitions/Posts' },
    });
    expect(schema.definitions.Posts.properties.user).toMatchObject({
      $ref: '#/definitions/User',
    });
  });

  it('validates editable field JSON and applies the nullable option', () => {
    expect(() => parseEditableTableFields('{"email": {"type": "string"}}')).toThrow(
      /nullable/
    );
    const fields = parseEditableTableFields(
      '{"amount":{"type":"decimal","nullable":false},"optional":{"type":"string","nullable":true,"optional":true}}'
    );
    const schema = createDatabaseJsonSchema(
      users,
      'User',
      fields,
      [users],
      new Map(),
      false,
      false
    ) as { definitions: Record<string, { properties: Record<string, unknown>; required: string[] }> };

    expect(schema.definitions.User.properties.amount).toMatchObject({ type: 'number' });
    expect(schema.definitions.User.properties.optional).toMatchObject({ type: 'string' });
    expect(schema.definitions.User.required).toEqual(['amount']);
  });

  it('builds Index response models with fixed pagination and typed records', async () => {
    const userFields = parseEditableTableFields(createEditableTableFields(users));
    const indexJson = createDatabaseResponseJson(userFields, 'index');
    const schema = createDatabaseResponseJsonSchemaForTables(
      [{ table: users, modelName: 'UserResponse', fields: userFields }],
      [users, posts],
      new Map([['users', userFields]]),
      'index',
      new Map([['users', indexJson]]),
      false,
      true
    ) as { definitions: Record<string, { properties: Record<string, unknown> }> };
    const response = schema.definitions.UserResponse;
    const pagination = response.properties.data as {
      $ref: string;
    };
    const paginationName = pagination.$ref.split('/').pop()!;
    const paginationSchema = schema.definitions[paginationName];
    const recordArray = paginationSchema.properties.data as {
      type: string;
      items: { $ref: string };
    };
    const recordName = recordArray.items.$ref.split('/').pop()!;

    expect(response.properties).toMatchObject({
      success: { type: 'boolean' },
      message: { type: ['string', 'null'] },
    });
    expect(paginationSchema.properties).toMatchObject({
      current_page: { type: 'integer' },
      current_page_url: { type: 'string' },
      next_page_url: { type: ['string', 'null'] },
      per_page: { type: 'integer' },
    });
    expect(recordArray.type).toBe('array');
    expect(schema.definitions[recordName].properties.email).toMatchObject({
      type: ['string', 'null'],
    });

    const files = await generateQuicktypeFilesFromSchemas(
      [{ name: 'UserResponse', schema: JSON.stringify(schema) }],
      'typescript'
    );
    const output = files.map((file) => file.content).join('\n');
    expect(output).toContain('export interface UserResponse');
    expect(output).toContain('export interface UserResponsePagination');
    expect(output).toContain('UserResponseRecord[]');
    expect(output).toMatch(/email:\s+null \| string/);
  });

  it('builds Show envelopes and follows edited table fields for different tables', async () => {
    const userFields = parseEditableTableFields(createEditableTableFields(users));
    const postFields = parseEditableTableFields(createEditableTableFields(posts));
    const editedShow = JSON.stringify({
      success: true,
      message: null,
      data: { id: 8, user_id: 3, published: true },
    });
    const schema = createDatabaseResponseJsonSchemaForTables(
      [
        { table: users, modelName: 'UserResponse', fields: userFields },
        { table: posts, modelName: 'PostResponse', fields: postFields },
      ],
      [users, posts],
      new Map([
        ['users', userFields],
        ['posts', postFields],
      ]),
      'show',
      new Map([
        ['users', createDatabaseResponseJson(userFields, 'show')],
        ['posts', editedShow],
      ]),
      false,
      true
    ) as { definitions: Record<string, { properties: Record<string, unknown> }> };

    expect(schema.definitions.UserResponse.properties.data).toMatchObject({
      $ref: '#/definitions/UserResponseRecord',
    });
    expect(schema.definitions.PostsShowResponse.properties.data).toMatchObject({
      $ref: '#/definitions/PostsShowResponseRecord',
    });
    expect(schema.definitions.PostsShowResponseRecord.properties.published).toMatchObject({
      type: 'boolean',
    });
    expect(schema.definitions.PostsShowResponse.properties.message).toMatchObject({
      type: ['string', 'null'],
    });
    const files = await generateQuicktypeFilesFromSchemas(
      [{ name: 'UserResponse', schema: JSON.stringify(schema) }],
      'typescript'
    );
    const output = files.map((file) => file.content).join('\n');
    expect(output).toContain('export interface UserResponse');
    expect(output).toMatch(/data:\s+UserResponseRecord/);
  });

  it('preserves nested JSON fields and nullable values inside response records', async () => {
    const table: IdeTableSchema = {
      name: 'settings',
      columns: [{ name: 'payload', type: 'json', nullable: true }],
    };
    const fields = parseEditableTableFields(createEditableTableFields(table));
    const responseJson = JSON.stringify({
      success: true,
      message: null,
      data: {
        payload: {
          preferences: { theme: 'dark' },
          alerts: [{ channel: 'email', enabled: true }],
        },
      },
    });
    const schema = createDatabaseResponseJsonSchemaForTables(
      [{ table, modelName: 'SettingsResponse', fields }],
      [table],
      new Map([['settings', fields]]),
      'show',
      new Map([['settings', responseJson]]),
      false,
      true
    ) as { definitions: Record<string, { properties: Record<string, unknown> }> };
    const record = schema.definitions.SettingsResponseRecord.properties.payload as {
      type: string[];
      properties: Record<string, unknown>;
    };
    expect(record.type).toEqual(['object', 'null']);
    expect(record.properties.preferences).toMatchObject({
      type: 'object',
      properties: { theme: { type: 'string' } },
    });
    expect(record.properties.alerts).toMatchObject({
      type: 'array',
      items: {
        type: 'object',
        properties: {
          channel: { type: 'string' },
          enabled: { type: 'boolean' },
        },
      },
    });

    const files = await generateQuicktypeFilesFromSchemas(
      [{ name: 'SettingsResponse', schema: JSON.stringify(schema) }],
      'typescript'
    );
    const output = files.map((file) => file.content).join('\n');
    expect(output).toContain('preferences');
    expect(output).toContain('alerts');
  });

  it('rejects malformed Index and Show envelope JSON instead of generating a wrong model', () => {
    const fields = parseEditableTableFields(createEditableTableFields(users));
    const selected = [{ table: users, modelName: 'UserResponse', fields }];
    const options = [selected, [users], new Map([['users', fields]])] as const;
    expect(() =>
      createDatabaseResponseJsonSchemaForTables(
        ...options,
        'index',
        new Map([['users', '{"success":true,"message":null,"data":{"data":[]}}']]),
        false,
        true
      )
    ).toThrow(/missing field "current_page"/);
    expect(() =>
      createDatabaseResponseJsonSchemaForTables(
        ...options,
        'show',
        new Map([['users', '{"success":true,"message":null,"data":[]}']]),
        false,
        true
      )
    ).toThrow(/record object/);
  });

  it.each(getQuicktypeLanguages())(
    'generates Index and Show response schemas in $displayName',
    async (language) => {
      const fields = parseEditableTableFields(createEditableTableFields(users));
      for (const mode of ['index', 'show'] as const) {
        const schema = createDatabaseResponseJsonSchemaForTables(
          [{ table: users, modelName: 'UserResponse', fields }],
          [users, posts],
          new Map([['users', fields]]),
          mode,
          new Map([[`users`, createDatabaseResponseJson(fields, mode)]]),
          false,
          true
        );
        const files = await generateQuicktypeFilesFromSchemas(
          [{ name: 'UserResponse', schema: JSON.stringify(schema) }],
          language.name
        );
        expect(files.length).toBeGreaterThan(0);
        expect(files.every((file) => file.content.trim().length > 0)).toBe(true);
      }
    }
  );

  it('generates multi-table JSON Schema models and exposes renderer options by language', async () => {
    const userFields = parseEditableTableFields(createEditableTableFields(users));
    const postFields = parseEditableTableFields(createEditableTableFields(posts));
    const tableFields = new Map([
      ['users', userFields],
      ['posts', postFields],
    ]);
    const schema = createDatabaseJsonSchemaForTables(
      [
        { table: users, modelName: 'User', fields: userFields },
        { table: posts, modelName: 'Post', fields: postFields },
      ],
      [users, posts],
      tableFields,
      true,
      true
    );
    const schemas = [{ name: 'User', schema: JSON.stringify(schema) }];
    const generated = await generateQuicktypeFilesFromSchemas(schemas, 'typescript');
    const output = generated.map((file) => file.content).join('\n');

    expect(generated.length).toBeGreaterThan(0);
    expect(output).toMatch(/email:\s+null \| string/);
    expect(output).toMatch(/posts\?:\s+Post\[\]/);
    expect(output).toMatch(/user\?:\s+User/);
    expect(output).toContain('export interface User');
    expect(output).toContain('export interface Post');
    expect(output).not.toContain('export interface Users');
    expect(output).not.toContain('export interface Posts');
    expect(getQuicktypeLanguages().find((language) => language.name === 'dart')?.options)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'just-types' }),
        expect.objectContaining({ name: 'final-props' }),
      ]));
  });
});
