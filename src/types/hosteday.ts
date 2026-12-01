/**
 * Typed domain models for Hosteday Control Plane IDE API responses and
 * workspace code/config generation.
 */

export type IdeEnvironmentRole = 'owner' | 'admin' | 'developer' | 'viewer' | string;

export type DetectedProjectType = 'flutter' | 'kotlin' | 'python' | 'general';

export type SupportedUriScheme = 'vscode' | 'vscode-insiders' | 'cursor' | 'windsurf' | string;

export interface IdeUser {
  readonly id: string | number;
  readonly name: string;
  readonly email: string;
  readonly avatar_url?: string | null;
}

export interface IdeEnvironmentFeatures {
  readonly push_notifications?: boolean;
  readonly realtime_websockets?: boolean;
  readonly database_management?: boolean;
  readonly background_jobs?: boolean;
  readonly custom_domains?: boolean;
  readonly [key: string]: boolean | string | number | undefined;
}

export interface IdeEnvironment {
  readonly id: string;
  readonly name: string;
  readonly slug?: string;
  readonly domain?: string;
  readonly project_domain?: string;
  readonly api_base_url?: string;
  readonly status?: string;
  readonly role: IdeEnvironmentRole;
  readonly plan?: string;
  readonly features?: IdeEnvironmentFeatures;
}

export interface IdeFirebaseFiles {
  readonly android_google_services_json?: string | Record<string, unknown> | null;
  readonly ios_google_service_info_plist?: string | null;
  readonly web_firebase_config_json?: string | Record<string, unknown> | null;
  /** Official Control Plane keys */
  readonly google_services_json?: string | Record<string, unknown> | null;
  readonly google_service_info_plist?: string | null;
  readonly firebase_config?: string | Record<string, unknown> | null;
  readonly firebase_config_json?: string | Record<string, unknown> | null;
}

export interface IdeEnvironmentConfig {
  readonly app_name?: string;
  readonly slug?: string;
  readonly environment_id: string;
  readonly project_domain: string;
  readonly api_base_url: string;
  readonly base_url?: string;
  readonly project_api_key?: string | null;
  readonly api_token_header?: string;
  readonly realtime_app_key?: string | null;
  readonly realtime_host?: string | null;
  readonly realtime_scheme?: 'ws' | 'wss' | string;
  readonly realtime_port?: number;
  readonly realtime_channel?: string | null;
  readonly ws_channel?: string | null;
  readonly notifications_enabled?: boolean;
  readonly default_notification_topic?: string | null;
  readonly jobs_enabled?: boolean;
  readonly jobs_path?: string;
  readonly features?: IdeEnvironmentFeatures;
  readonly firebase_api_key?: string | null;
  readonly firebase_app_id?: string | null;
  readonly firebase_messaging_sender_id?: string | null;
  readonly firebase_project_id?: string | null;
  readonly firebase_vapid_key?: string | null;
  readonly firebase_auth_domain?: string | null;
  readonly firebase_storage_bucket?: string | null;
  readonly firebase_measurement_id?: string | null;
  readonly firebase_files?: IdeFirebaseFiles | null;
}

export interface IdeColumnSchema {
  readonly name: string;
  readonly type: string;
  readonly data_type?: string;
  readonly nullable?: boolean;
  readonly primary?: boolean;
  readonly is_primary?: boolean;
  readonly auto_increment?: boolean;
  readonly default?: string | number | boolean | null;
  readonly length?: number | null;
  readonly references?: string | Record<string, unknown> | null;
  readonly referenced_table?: string | null;
  readonly foreign_table?: string | null;
}

export interface IdeTableRelation {
  readonly name?: string;
  readonly type?: string;
  readonly relation_type?: string;
  readonly cardinality?: string;
  readonly column?: string;
  readonly foreign_key?: string;
  readonly related_table?: string;
  readonly referenced_table?: string;
  readonly target_table?: string;
  readonly table?: string;
  readonly foreign_column?: string;
  readonly referenced_column?: string;
}

export interface IdeTableSchema {
  readonly name: string;
  readonly columns: readonly IdeColumnSchema[];
  readonly relations?: readonly IdeTableRelation[];
  readonly routes?: readonly IdeDynamicRoute[];
  readonly row_count?: number;
  readonly resource_path?: string;
}

export interface IdeDynamicRoute {
  readonly id?: string | number;
  readonly method: string;
  readonly path: string;
  readonly uri?: string;
  readonly table?: string | null;
  readonly table_name?: string | null;
  readonly action?: string | null;
  readonly auth_required?: boolean;
  readonly middleware?: readonly string[];
  readonly description?: string | null;
}

export type ConfigTargetPlatform = 'flutter' | 'kotlin' | 'python' | 'web';

export type MenuScope =
  | 'sidebar_toolbar'
  | 'explorer_files'
  | 'editor_entrypoint'
  | 'editor_code_file';

export interface ScopedAction {
  readonly id: string;
  readonly allowedScopes: readonly MenuScope[];
  readonly excludedScopes?: readonly MenuScope[];
  readonly alreadyApplied?: boolean;
}

export interface SkippedConfigEntry {
  readonly path: string;
  readonly reason: string;
}

export interface PlatformPrerequisiteCheck {
  readonly platform: ConfigTargetPlatform;
  readonly ready: boolean;
  readonly missingReasons: readonly string[];
  readonly existingFolders: readonly string[];
  readonly missingFolders: readonly string[];
}

export interface PlatformConfigSyncResult {
  readonly platform: ConfigTargetPlatform;
  readonly environmentId: string;
  readonly placedFiles: readonly string[];
  readonly skippedFiles: readonly SkippedConfigEntry[];
}

export interface WorkspaceConfigResult {
  readonly projectType: DetectedProjectType;
  readonly environmentId: string;
  readonly createdFiles: readonly string[];
  readonly skippedFiles: readonly SkippedConfigEntry[];
  readonly linkedInSettings: boolean;
}
