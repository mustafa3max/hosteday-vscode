import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  DetectedProjectType,
  IdeColumnSchema,
  IdeTableSchema,
} from '../types/hosteday';
import { WorkspaceConfigurator } from './workspaceConfigurator';
import { fileChangePreview, PlannedFileChange } from './fileChangePreview';

export interface GeneratedCodeResult {
  readonly projectType: DetectedProjectType;
  readonly modelPath: string;
  readonly repositoryPath: string;
  readonly relativePaths: readonly string[];
}

/**
 * Generates strongly typed Model and Repository classes for a Hosteday table
 * in the detected workspace language (Dart / Flutter, Kotlin / Android, Python,
 * or TypeScript fallback) calling the canonical `Hosteday.client` CRUD methods:
 * `index`, `show`, `create`, `update`, and `delete`.
 */
export class CodeGenerator {
  constructor(private readonly configurator: WorkspaceConfigurator) {}

  public async generateForTable(
    workspaceFolder: vscode.WorkspaceFolder,
    table: IdeTableSchema
  ): Promise<GeneratedCodeResult | null> {
    const workspaceRoot = workspaceFolder.uri.fsPath;
    const changes: PlannedFileChange[] = [];
    const projectType = this.configurator.detectProjectType(workspaceRoot);
    const resourcePath = this.normalizeResourcePath(table.resource_path || table.name);
    const singularSnake = this.toSnakeCase(this.singularize(table.name));
    const className = this.toPascalCase(singularSnake);

    let modelPath: string;
    let repositoryPath: string;

    switch (projectType) {
      case 'flutter': {
        modelPath = path.join(workspaceRoot, 'lib', 'models', `${singularSnake}.dart`);
        repositoryPath = path.join(
          workspaceRoot,
          'lib',
          'repositories',
          `${singularSnake}_repository.dart`
        );
        changes.push(
          { path: modelPath, content: this.generateDartModel(className, table.columns) },
          {
            path: repositoryPath,
            content: this.generateDartRepository(className, singularSnake, resourcePath),
          }
        );
        break;
      }

      case 'kotlin': {
        const baseDir = path.join(
          workspaceRoot,
          'app',
          'src',
          'main',
          'java',
          'com',
          'hosteday',
          'generated'
        );
        modelPath = path.join(baseDir, 'models', `${className}.kt`);
        repositoryPath = path.join(baseDir, 'repositories', `${className}Repository.kt`);
        changes.push(
          { path: modelPath, content: this.generateKotlinModel(className, table.columns) },
          {
            path: repositoryPath,
            content: this.generateKotlinRepository(className, resourcePath),
          }
        );
        break;
      }

      case 'python': {
        const baseDir = fs.existsSync(path.join(workspaceRoot, 'app'))
          ? path.join(workspaceRoot, 'app')
          : workspaceRoot;
        modelPath = path.join(baseDir, 'models', `${singularSnake}.py`);
        repositoryPath = path.join(baseDir, 'repositories', `${singularSnake}_repository.py`);
        for (const directory of new Set([
          path.dirname(modelPath),
          path.dirname(repositoryPath),
        ])) {
          const initPath = path.join(directory, '__init__.py');
          if (!fs.existsSync(initPath)) {
            changes.push({ path: initPath, content: '' });
          }
        }
        changes.push(
          { path: modelPath, content: this.generatePythonModel(className, table.columns) },
          {
            path: repositoryPath,
            content: this.generatePythonRepository(className, singularSnake, resourcePath),
          }
        );
        break;
      }

      case 'general':
      default: {
        modelPath = path.join(workspaceRoot, 'src', 'models', `${singularSnake}.ts`);
        repositoryPath = path.join(
          workspaceRoot,
          'src',
          'repositories',
          `${singularSnake}Repository.ts`
        );
        changes.push(
          { path: modelPath, content: this.generateTypeScriptModel(className, table.columns) },
          {
            path: repositoryPath,
            content: this.generateTypeScriptRepository(className, singularSnake, resourcePath),
          }
        );
        break;
      }
    }

    const applied = await fileChangePreview.previewAndApply(workspaceRoot, changes);
    if (!applied) {
      return null;
    }

    const relativePaths = [
      this.rel(workspaceRoot, modelPath),
      this.rel(workspaceRoot, repositoryPath),
    ];

    return {
      projectType,
      modelPath,
      repositoryPath,
      relativePaths,
    };
  }

  // ---------------------------------------------------------------------------
  // Dart / Flutter Generator
  // ---------------------------------------------------------------------------

  private generateDartModel(
    className: string,
    columns: readonly IdeColumnSchema[]
  ): string {
    const safeCols = this.ensureColumns(columns);
    const fields = safeCols.map((col) => {
      const dartType = this.mapSqlToDartType(col);
      const prop = this.toCamelCase(col.name);
      const nullableSuffix = this.isNullable(col) ? '?' : '';
      return { col, dartType, prop, nullableSuffix };
    });

    const fieldDecls = fields
      .map((f) => `  final ${f.dartType}${f.nullableSuffix} ${f.prop};`)
      .join('\n');

    const ctorParams = fields
      .map((f) => `    ${f.nullableSuffix ? '' : 'required '}this.${f.prop},`)
      .join('\n');

    const fromJsonLines = fields
      .map((f) => `      ${f.prop}: ${this.dartFromJsonExpr(f.col, f.dartType)},`)
      .join('\n');

    const toJsonLines = fields
      .map((f) => {
        const expr =
          f.dartType === 'DateTime'
            ? f.nullableSuffix
              ? `${f.prop}?.toIso8601String()`
              : `${f.prop}.toIso8601String()`
            : f.prop;
        return `      '${f.col.name}': ${expr},`;
      })
      .join('\n');

    return [
      '// GENERATED BY Hosteday Cloud VS Code Extension.',
      '',
      `class ${className} {`,
      fieldDecls,
      '',
      `  const ${className}({`,
      ctorParams,
      '  });',
      '',
      `  factory ${className}.fromJson(Map<String, dynamic> json) {`,
      `    return ${className}(`,
      fromJsonLines,
      '    );',
      '  }',
      '',
      '  Map<String, dynamic> toJson() {',
      '    return <String, dynamic>{',
      toJsonLines,
      '    };',
      '  }',
      '}',
      '',
    ].join('\n');
  }

  private generateDartRepository(
    className: string,
    singularSnake: string,
    resourcePath: string
  ): string {
    return [
      '// GENERATED BY Hosteday Cloud VS Code Extension.',
      "import 'package:hosteday_flutter/hosteday_flutter.dart';",
      `import '../models/${singularSnake}.dart';`,
      '',
      `class ${className}Repository {`,
      `  static const String resource = '${resourcePath}';`,
      '',
      `  Future<List<${className}>> index({`,
      '    int? page,',
      '    String? search,',
      '    Map<String, Object?>? filters,',
      '    bool withAuth = true,',
      '  }) async {',
      '    final result = await Hosteday.client.index(',
      '      resource,',
      '      page: page,',
      '      search: search,',
      '      filters: filters,',
      '      withAuth: withAuth,',
      '    );',
      `    return result.items.map(${className}.fromJson).toList();`,
      '  }',
      '',
      `  Future<${className}> show(Object id, {bool withAuth = true}) async {`,
      '    final data = await Hosteday.client.show(',
      '      resource,',
      '      id: id,',
      '      withAuth: withAuth,',
      '    );',
      `    return ${className}.fromJson(data);`,
      '  }',
      '',
      `  Future<${className}> create(Map<String, dynamic> body, {bool withAuth = true}) async {`,
      '    final data = await Hosteday.client.create(',
      '      resource,',
      '      body: body,',
      '      withAuth: withAuth,',
      '    );',
      `    return ${className}.fromJson(data);`,
      '  }',
      '',
      `  Future<${className}> update(Object id, Map<String, dynamic> body, {bool withAuth = true}) async {`,
      '    final data = await Hosteday.client.update(',
      '      resource,',
      '      id: id,',
      '      body: body,',
      '      withAuth: withAuth,',
      '    );',
      `    return ${className}.fromJson(data);`,
      '  }',
      '',
      '  Future<Map<String, dynamic>> delete(Object id, {bool withAuth = true}) {',
      '    return Hosteday.client.delete(',
      '      resource,',
      '      id: id,',
      '      withAuth: withAuth,',
      '    );',
      '  }',
      '}',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Kotlin / Android Generator
  // ---------------------------------------------------------------------------

  private generateKotlinModel(
    className: string,
    columns: readonly IdeColumnSchema[]
  ): string {
    const safeCols = this.ensureColumns(columns);
    const props = safeCols.map((col) => {
      const ktType = this.mapSqlToKotlinType(col);
      const prop = this.toCamelCase(col.name);
      const nullable = this.isNullable(col);
      const serialName =
        prop !== col.name ? `    @SerialName("${col.name}")\n` : '';
      const defaultSuffix = nullable ? '? = null' : '';
      return `${serialName}    val ${prop}: ${ktType}${defaultSuffix}`;
    });

    const needsJsonObject = safeCols.some(
      (col) => this.mapSqlToKotlinType(col) === 'JsonObject'
    );

    return [
      '// GENERATED BY Hosteday Cloud VS Code Extension.',
      'package com.hosteday.generated.models',
      '',
      'import kotlinx.serialization.SerialName',
      'import kotlinx.serialization.Serializable',
      ...(needsJsonObject ? ['import kotlinx.serialization.json.JsonObject'] : []),
      '',
      '@Serializable',
      `data class ${className}(`,
      props.join(',\n'),
      ')',
      '',
    ].join('\n');
  }

  private generateKotlinRepository(
    className: string,
    resourcePath: string
  ): string {
    return [
      '// GENERATED BY Hosteday Cloud VS Code Extension.',
      'package com.hosteday.generated.repositories',
      '',
      'import com.hosteday.sdk.core.Hosteday',
      `import com.hosteday.generated.models.${className}`,
      'import kotlinx.serialization.json.Json',
      'import kotlinx.serialization.json.JsonObject',
      'import kotlinx.serialization.json.decodeFromJsonElement',
      '',
      `class ${className}Repository(`,
      '    private val json: Json = Json { ignoreUnknownKeys = true }',
      ') {',
      '    companion object {',
      `        const val RESOURCE = "${resourcePath}"`,
      '    }',
      '',
      `    suspend fun index(page: Int = 1, search: String? = null, withAuth: Boolean = true): List<${className}> {`,
      '        val pageResult = Hosteday.client.index(',
      '            RESOURCE,',
      '            page = page,',
      '            search = search,',
      '            withAuth = withAuth',
      '        )',
      `        return pageResult.items.map { json.decodeFromJsonElement<${className}>(it) }`,
      '    }',
      '',
      `    suspend fun show(id: Any, withAuth: Boolean = true): ${className} {`,
      '        val record = Hosteday.client.show(',
      '            RESOURCE,',
      '            id = id,',
      '            withAuth = withAuth',
      '        )',
      `        return json.decodeFromJsonElement<${className}>(record)`,
      '    }',
      '',
      `    suspend fun create(body: Map<String, Any?>, withAuth: Boolean = true): ${className} {`,
      '        val record = Hosteday.client.create(',
      '            RESOURCE,',
      '            body = body,',
      '            withAuth = withAuth',
      '        )',
      `        return json.decodeFromJsonElement<${className}>(record)`,
      '    }',
      '',
      `    suspend fun update(id: Any, body: Map<String, Any?>, withAuth: Boolean = true): ${className} {`,
      '        val record = Hosteday.client.update(',
      '            RESOURCE,',
      '            id = id,',
      '            body = body,',
      '            withAuth = withAuth',
      '        )',
      `        return json.decodeFromJsonElement<${className}>(record)`,
      '    }',
      '',
      '    suspend fun delete(id: Any, withAuth: Boolean = true): JsonObject {',
      '        return Hosteday.client.delete(',
      '            RESOURCE,',
      '            id = id,',
      '            withAuth = withAuth',
      '        )',
      '    }',
      '}',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // Python Generator (`hosteday_python` v0.1.0)
  // ---------------------------------------------------------------------------

  private generatePythonModel(
    className: string,
    columns: readonly IdeColumnSchema[]
  ): string {
    const safeCols = this.ensureColumns(columns);
    // Required fields first, optional fields last (Python dataclass rule)
    const sortedCols = [
      ...safeCols.filter((c) => !this.isNullable(c)),
      ...safeCols.filter((c) => this.isNullable(c)),
    ];

    const fieldLines = sortedCols.map((col) => {
      const pyType = this.mapSqlToPythonType(col);
      const name = this.toSnakeCase(col.name);
      return this.isNullable(col)
        ? `    ${name}: ${pyType} | None = None`
        : `    ${name}: ${pyType}`;
    });

    const fromDictLines = sortedCols.map((col) => {
      const name = this.toSnakeCase(col.name);
      return `            ${name}=data.get("${col.name}"),`;
    });

    const toDictLines = sortedCols.map((col) => {
      const name = this.toSnakeCase(col.name);
      return `            "${col.name}": self.${name},`;
    });

    return [
      '"""GENERATED BY Hosteday Cloud VS Code Extension."""',
      '',
      'from __future__ import annotations',
      '',
      'from dataclasses import dataclass',
      'from typing import Any',
      '',
      '',
      '@dataclass(slots=True)',
      `class ${className}:`,
      ...fieldLines,
      '',
      '    @classmethod',
      `    def from_dict(cls, data: dict[str, Any]) -> ${className}:`,
      '        return cls(',
      ...fromDictLines,
      '        )',
      '',
      '    def to_dict(self) -> dict[str, Any]:',
      '        return {',
      ...toDictLines,
      '        }',
      '',
    ].join('\n');
  }

  private generatePythonRepository(
    className: string,
    singularSnake: string,
    resourcePath: string
  ): string {
    return [
      '"""GENERATED BY Hosteday Cloud VS Code Extension."""',
      '',
      'from __future__ import annotations',
      '',
      'from typing import Any',
      '',
      'from hosteday import Hosteday',
      '',
      `from ..models.${singularSnake} import ${className}`,
      '',
      '',
      `class ${className}Repository:`,
      `    resource: str = "${resourcePath}"`,
      '',
      '    async def index(',
      '        self,',
      '        *,',
      '        page: int = 1,',
      '        per_page: int = 20,',
      '        search: str | None = None,',
      '        filters: dict[str, Any] | None = None,',
      '        with_auth: bool = True,',
      `    ) -> list[${className}]:`,
      '        result = await Hosteday.client.index(',
      '            self.resource,',
      '            page=page,',
      '            per_page=per_page,',
      '            search=search,',
      '            filters=filters,',
      '            with_auth=with_auth,',
      '        )',
      `        return [${className}.from_dict(item) for item in result.items]`,
      '',
      '    async def show(',
      '        self,',
      '        record_id: int | str,',
      '        *,',
      '        with_auth: bool = True,',
      `    ) -> ${className}:`,
      '        record = await Hosteday.client.show(',
      '            self.resource,',
      '            id=record_id,',
      '            with_auth=with_auth,',
      '        )',
      `        return ${className}.from_dict(record)`,
      '',
      '    async def create(',
      '        self,',
      '        body: dict[str, Any],',
      '        *,',
      '        with_auth: bool = True,',
      `    ) -> ${className}:`,
      '        record = await Hosteday.client.create(',
      '            self.resource,',
      '            body=body,',
      '            with_auth=with_auth,',
      '        )',
      `        return ${className}.from_dict(record)`,
      '',
      '    async def update(',
      '        self,',
      '        record_id: int | str,',
      '        body: dict[str, Any],',
      '        *,',
      '        with_auth: bool = True,',
      `    ) -> ${className}:`,
      '        record = await Hosteday.client.update(',
      '            self.resource,',
      '            id=record_id,',
      '            body=body,',
      '            with_auth=with_auth,',
      '        )',
      `        return ${className}.from_dict(record)`,
      '',
      '    async def delete(',
      '        self,',
      '        record_id: int | str,',
      '        *,',
      '        with_auth: bool = True,',
      '    ) -> dict[str, Any]:',
      '        return await Hosteday.client.delete(',
      '            self.resource,',
      '            id=record_id,',
      '            with_auth=with_auth,',
      '        )',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // TypeScript Fallback Generator (General / Web projects)
  // ---------------------------------------------------------------------------

  private generateTypeScriptModel(
    className: string,
    columns: readonly IdeColumnSchema[]
  ): string {
    const safeCols = this.ensureColumns(columns);
    const props = safeCols.map((col) => {
      const tsType = this.mapSqlToTsType(col);
      const nullable = this.isNullable(col) ? ' | null' : '';
      return `  readonly ${col.name}: ${tsType}${nullable};`;
    });

    return [
      '// GENERATED BY Hosteday Cloud VS Code Extension.',
      '',
      `export interface ${className} {`,
      ...props,
      '}',
      '',
    ].join('\n');
  }

  private generateTypeScriptRepository(
    className: string,
    singularSnake: string,
    resourcePath: string
  ): string {
    return [
      '// GENERATED BY Hosteday Cloud VS Code Extension.',
      `import { ${className} } from '../models/${singularSnake}';`,
      '',
      'export interface HostedayCrudClient {',
      '  index<T>(resource: string, params?: Record<string, unknown>): Promise<{ items: T[] }>;',
      '  show<T>(resource: string, id: string | number): Promise<T>;',
      '  create<T>(resource: string, body: Partial<T>): Promise<T>;',
      '  update<T>(resource: string, id: string | number, body: Partial<T>): Promise<T>;',
      '  delete(resource: string, id: string | number): Promise<{ deleted: boolean }>;',
      '}',
      '',
      `export class ${className}Repository {`,
      `  public static readonly resource = '${resourcePath}';`,
      '',
      '  constructor(private readonly client: HostedayCrudClient) {}',
      '',
      `  public async index(params?: Record<string, unknown>): Promise<${className}[]> {`,
      `    const page = await this.client.index<${className}>(${className}Repository.resource, params);`,
      '    return page.items;',
      '  }',
      '',
      `  public show(id: string | number): Promise<${className}> {`,
      `    return this.client.show<${className}>(${className}Repository.resource, id);`,
      '  }',
      '',
      `  public create(body: Partial<${className}>): Promise<${className}> {`,
      `    return this.client.create<${className}>(${className}Repository.resource, body);`,
      '  }',
      '',
      `  public update(id: string | number, body: Partial<${className}>): Promise<${className}> {`,
      `    return this.client.update<${className}>(${className}Repository.resource, id, body);`,
      '  }',
      '',
      '  public delete(id: string | number): Promise<{ deleted: boolean }> {',
      `    return this.client.delete(${className}Repository.resource, id);`,
      '  }',
      '}',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------------------
  // SQL Type Mapping & Naming Helpers
  // ---------------------------------------------------------------------------

  private ensureColumns(columns: readonly IdeColumnSchema[]): readonly IdeColumnSchema[] {
    if (columns.length > 0) {
      return columns;
    }
    return [{ name: 'id', type: 'bigint', primary: true, nullable: false }];
  }

  private isNullable(col: IdeColumnSchema): boolean {
    if (col.primary || col.is_primary) {
      return false;
    }
    return Boolean(col.nullable);
  }

  private rawSqlType(col: IdeColumnSchema): string {
    return (col.data_type || col.type || 'string').toLowerCase().trim();
  }

  private mapSqlToDartType(col: IdeColumnSchema): string {
    const t = this.rawSqlType(col);
    if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') {
      return 'bool';
    }
    if (/(int|serial|year)/.test(t)) {
      return 'int';
    }
    if (/(decimal|numeric|float|double|real)/.test(t)) {
      return 'double';
    }
    if (/(timestamp|datetime|date)/.test(t)) {
      return 'DateTime';
    }
    if (/(json|jsonb|object)/.test(t)) {
      return 'Map<String, dynamic>';
    }
    return 'String';
  }

  private dartFromJsonExpr(col: IdeColumnSchema, dartType: string): string {
    const key = `json['${col.name}']`;
    const nullable = this.isNullable(col);
    switch (dartType) {
      case 'int':
        return nullable
          ? `(${key} as num?)?.toInt()`
          : `(${key} as num).toInt()`;
      case 'double':
        return nullable
          ? `(${key} as num?)?.toDouble()`
          : `(${key} as num).toDouble()`;
      case 'bool':
        return nullable
          ? `${key} == null ? null : (${key} == true || ${key} == 1)`
          : `(${key} == true || ${key} == 1)`;
      case 'DateTime':
        return nullable
          ? `${key} != null ? DateTime.tryParse(${key}.toString()) : null`
          : `DateTime.parse(${key}.toString())`;
      case 'Map<String, dynamic>':
        return nullable
          ? `${key} is Map<String, dynamic> ? ${key} as Map<String, dynamic> : null`
          : `Map<String, dynamic>.from(${key} as Map)`;
      default:
        return nullable ? `${key}?.toString()` : `${key}?.toString() ?? ''`;
    }
  }

  private mapSqlToKotlinType(col: IdeColumnSchema): string {
    const t = this.rawSqlType(col);
    if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') {
      return 'Boolean';
    }
    if (t.includes('bigint') || t.includes('bigserial')) {
      return 'Long';
    }
    if (/(int|serial|year)/.test(t)) {
      return 'Int';
    }
    if (/(decimal|numeric|float|double|real)/.test(t)) {
      return 'Double';
    }
    if (/(json|jsonb|object)/.test(t)) {
      return 'JsonObject';
    }
    return 'String';
  }

  private mapSqlToPythonType(col: IdeColumnSchema): string {
    const t = this.rawSqlType(col);
    if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') {
      return 'bool';
    }
    if (/(int|serial|year)/.test(t)) {
      return 'int';
    }
    if (/(decimal|numeric|float|double|real)/.test(t)) {
      return 'float';
    }
    if (/(json|jsonb|object)/.test(t)) {
      return 'dict[str, Any]';
    }
    return 'str';
  }

  private mapSqlToTsType(col: IdeColumnSchema): string {
    const t = this.rawSqlType(col);
    if (t === 'tinyint(1)' || t === 'bool' || t === 'boolean') {
      return 'boolean';
    }
    if (/(int|serial|year|decimal|numeric|float|double|real)/.test(t)) {
      return 'number';
    }
    if (/(json|jsonb|object)/.test(t)) {
      return 'Record<string, unknown>';
    }
    return 'string';
  }

  private normalizeResourcePath(raw: string): string {
    return raw
      .trim()
      .replace(/^\/+/, '')
      .replace(/^api\/+/i, '')
      .replace(/\/+$/, '');
  }

  private singularize(word: string): string {
    const lower = word.trim();
    if (lower.endsWith('ies') && lower.length > 3) {
      return `${lower.slice(0, -3)}y`;
    }
    if (/(ses|xes|zes|ches|shes)$/.test(lower) && lower.length > 3) {
      return lower.slice(0, -2);
    }
    if (lower.endsWith('s') && !lower.endsWith('ss') && lower.length > 2) {
      return lower.slice(0, -1);
    }
    return lower;
  }

  private toSnakeCase(input: string): string {
    return input
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase();
  }

  private toCamelCase(input: string): string {
    const parts = this.toSnakeCase(input).split('_').filter(Boolean);
    if (parts.length === 0) {
      return 'field';
    }
    return (
      parts[0] +
      parts
        .slice(1)
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join('')
    );
  }

  private toPascalCase(input: string): string {
    const camel = this.toCamelCase(input);
    return camel.charAt(0).toUpperCase() + camel.slice(1);
  }

  private rel(workspaceRoot: string, absolutePath: string): string {
    return path.relative(workspaceRoot, absolutePath).replace(/\\/g, '/');
  }
}
