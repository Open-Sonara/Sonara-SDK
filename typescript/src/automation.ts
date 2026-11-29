/**
 * Sonara Flow automation: workflow triggers a module fires and actions workflows call (the manifest's `automation`).
 *
 * ```ts
 * import { Module } from "sonara-sdk/module";
 * import { ActionError, field, produced } from "sonara-sdk";
 *
 * const module = new Module("community.example.podcasts");
 * module.automationTrigger("new_episode", { label: "New episode", produces: [produced("title", "text", "Title")] });
 * module.automationAction("tag", {
 *   label: "Tag the episode", fields: [field("tag", "Tag", "text", { required: true })],
 *   produces: [produced("tagged", "boolean", "Tagged")], dry_run: true, idempotent: true,
 * }, async (request) => {
 *   if (request.dryRun) return { outputs: { tagged: false }, would: `Tag as ${request.config.tag}` };
 *   if (!quotaLeft()) throw new ActionError("quota", "Out of quota for today.");
 *   return { tagged: true }; // the step's output: nodes.<id>.tagged
 * });
 * const manifest = { ...rest, automation: module.automationManifest() };
 * await module.fire("new_episode", { title: "Episode 12" }); // after activation (the module's service key)
 * ```
 *
 * - **Actions.** Sonara calls `POST /sonara/v1/automation/actions/<id>`, signed like every request, with
 *   `{ action, config, context }`. Return the outputs (an object), `{ outputs, would }` (an `ActionResult`), or throw
 *   `ActionError` (`retry: true` lets the node's retry policy try again). Answers stay under 256 KB and arrive within
 *   the action's `timeout_ms`.
 * - **Dry runs.** Declare `dry_run: true` only when the handler checks `request.dryRun` and changes nothing then;
 *   Sonara skips actions that don't declare it in test runs, and the SDK never runs their handler in one.
 * - **Conditions** are actions whose output holds a boolean (`{ matched: true }`), followed by an If node.
 * - **Triggers.** `module.fire()` (or `client.fireTrigger()`) posts `{ trigger, payload, user_id?, execution_id? }` to
 *   `/api/v1/modules/self/automation/events` (needs `automation:triggers`). An event about a person (`user_id`) only
 *   reaches their workflows, and only when they share their activity with modules. When an action call caused the
 *   event, pass `request.executionId` so Sonara's loop protection knows which run it came from.
 */

export const ACTION_PATH = "/automation/actions/{action_id}";
export const EVENTS_PATH = "/api/v1/modules/self/automation/events";
export const AUTOMATION_PERMISSIONS = ["automation:triggers", "automation:actions"] as const;
/** No dots: node types are `module.<module id>.<action id>`. */
export const AUTOMATION_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const AUTOMATION_FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/;
export const AUTOMATION_FIELD_TYPES = [
  "text", "textarea", "number", "boolean", "select", "multiselect", "duration", "datetime", "template", "track",
  "album", "artist", "playlist", "genre", "mood", "key_value", "list",
] as const;
export const AUTOMATION_FIELD_KEYS = [
  "key", "label", "type", "required", "expressions", "help", "default", "options", "min", "max", "placeholder",
  "secret", "show_if",
] as const;
export const AUTOMATION_VALUE_TYPES = ["text", "number", "boolean", "date", "duration", "bytes", "list", "object"] as const;
export const AUTOMATION_PRODUCED_PATH = /^[a-z_][a-z0-9_]{0,39}(\.[a-z_][a-z0-9_]{0,39}){0,3}$/;
export const AUTOMATION_RESERVED_FIELD_KEYS = ["retry"] as const;
export const AUTOMATION_TRIGGER_KEYS = ["id", "label", "description", "produces"] as const;
export const AUTOMATION_ACTION_KEYS = [
  "id", "label", "description", "fields", "produces", "destructive", "idempotent", "permission", "scopes", "dry_run",
  "timeout_ms",
] as const;
export const AUTOMATION_SCOPES = ["personal", "shared", "system"] as const;
export const AUTOMATION_CONTEXT_FIELDS = [
  "execution_id", "workflow_id", "node_id", "step_id", "attempt", "test", "dry_run", "scope", "user_id",
] as const;
export const AUTOMATION_TIMEOUT_MS = { minimum: 1000, maximum: 60_000, default: 10_000 } as const;
export const AUTOMATION_LIMITS = { triggers: 20, actions: 30, fields: 30 } as const;
export const AUTOMATION_MAX_RESPONSE_BYTES = 256 * 1024;
export const AUTOMATION_MAX_PAYLOAD_BYTES = 64 * 1024;
export const AUTOMATION_RESERVED_PAYLOAD_KEYS = ["user_id", "event"] as const;
/** The Sonara permissions an action may require of the workflow's owner. */
export const SONARA_PERMISSIONS = [
  "library.view", "library.stream", "library.manage", "library.scan", "metadata.edit", "playlists.create",
  "imports.create", "acquisition.request", "acquisition.approve", "system.view", "system.manage",
] as const;

export type AutomationFieldType = (typeof AUTOMATION_FIELD_TYPES)[number];
export type AutomationValueType = (typeof AUTOMATION_VALUE_TYPES)[number];
export type AutomationScope = (typeof AUTOMATION_SCOPES)[number];

export interface AutomationField {
  key: string;
  label: string;
  type?: AutomationFieldType;
  required?: boolean;
  /** The value may contain `{{ expressions }}` (default true). */
  expressions?: boolean;
  help?: string;
  default?: string | number | boolean | string[] | null;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  placeholder?: string;
  /** Stored encrypted, never shown again and never exported (text fields only). */
  secret?: boolean;
  show_if?: { field: string; equals: string | number | boolean };
}

export interface AutomationProduced {
  path: string;
  type?: AutomationValueType;
  label: string;
}

export interface AutomationTrigger {
  id: string;
  label: string;
  description?: string;
  produces?: AutomationProduced[];
}

export interface AutomationAction {
  id: string;
  label: string;
  description?: string;
  fields?: AutomationField[];
  produces?: AutomationProduced[];
  destructive?: boolean;
  /** Safe to call again with the same step (retries, restarts). */
  idempotent?: boolean;
  /** A Sonara permission the workflow's owner must hold. */
  permission?: (typeof SONARA_PERMISSIONS)[number];
  scopes?: AutomationScope[];
  /** It handles test runs (`dryRun`) without changing anything; otherwise Sonara skips it in test runs. */
  dry_run?: boolean;
  timeout_ms?: number;
}

export interface Automation {
  triggers?: AutomationTrigger[];
  actions?: AutomationAction[];
}

/** Which run calls the action. `user_id` is the workflow's owner (null for system workflows). */
export interface AutomationContext {
  execution_id: string | null;
  workflow_id: string | null;
  node_id: string | null;
  step_id: string | null;
  attempt: number;
  test: boolean;
  dry_run: boolean;
  scope: string;
  user_id: string | null;
}

/** One call of an automation action: its settings (expressions rendered by Sonara, secrets decrypted). */
export interface ActionRequest {
  action: string;
  config: Record<string, unknown>;
  context: AutomationContext;
  dryRun: boolean;
  test: boolean;
  executionId: string | null;
  userId: string | null;
  headers: Record<string, string>;
}

/** An action's answer: its outputs (`nodes.<id>.*` in the workflow) and, for dry runs, `would`. */
export interface ActionResult {
  outputs: Record<string, unknown>;
  would?: string;
}

/** Fail the workflow step with a stable `code`; `retry: true` lets the node's retry policy try again. */
export class ActionError extends Error {
  readonly code: string;
  readonly retry: boolean;

  constructor(code: string, message: string, options: { retry?: boolean } = {}) {
    super(message);
    this.name = "ActionError";
    this.code = code;
    this.retry = options.retry ?? false;
  }

  toJSON(): { error: { code: string; message: string; retry: boolean } } {
    return { error: { code: this.code, message: this.message, retry: this.retry } };
  }
}

export function field(key: string, label: string, type: AutomationFieldType = "text", extra: Omit<AutomationField, "key" | "label" | "type"> = {}): AutomationField {
  return { key, label, type, ...extra };
}

export function produced(path: string, type: AutomationValueType, label: string): AutomationProduced {
  return { path, type, label };
}

export function option(value: string, label: string): { value: string; label: string } {
  return { value, label };
}

const text = (value: unknown): string | null => (value === undefined || value === null ? null : String(value));

export function automationContext(data: unknown): AutomationContext {
  const raw = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const attempt = raw["attempt"];
  return {
    execution_id: text(raw["execution_id"]), workflow_id: text(raw["workflow_id"]), node_id: text(raw["node_id"]),
    step_id: text(raw["step_id"]), attempt: typeof attempt === "number" && Number.isInteger(attempt) ? attempt : 1,
    test: raw["test"] === true, dry_run: raw["dry_run"] === true, scope: String(raw["scope"] ?? "personal"),
    user_id: text(raw["user_id"]),
  };
}

const isActionResult = (value: unknown): value is ActionResult =>
  !!value && typeof value === "object" && "outputs" in value && Object.keys(value).every((k) => k === "outputs" || k === "would");

/** The JSON answer for a handler's return value: `{ outputs, would? }`. */
export function actionAnswer(result: unknown): { outputs: Record<string, unknown>; would?: string } {
  if (result === undefined || result === null) return { outputs: {} };
  if (isActionResult(result)) return result.would ? { outputs: { ...result.outputs }, would: result.would } : { outputs: { ...result.outputs } };
  if (typeof result === "object" && !Array.isArray(result)) return { outputs: { ...(result as Record<string, unknown>) } };
  return { outputs: { result } };
}

type Loose = Record<string, unknown>;
const has = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
const objects = (value: unknown): Loose[] => (Array.isArray(value) ? value.filter((i): i is Loose => !!i && typeof i === "object" && !Array.isArray(i)) : []);

/** Problems Sonara would refuse in a manifest's `automation` section (empty when it looks fine). */
export function checkAutomation(automation: unknown, permissions: readonly string[]): string[] {
  if (automation === undefined || automation === null) return [];
  if (typeof automation !== "object" || Array.isArray(automation)) return ["automation: an object with triggers and actions"];
  const section = automation as Loose;
  const problems = Object.keys(section).filter((k) => k !== "triggers" && k !== "actions").map((k) => `automation: unknown key ${k}`);
  const triggers = section["triggers"] ?? [];
  const actions = section["actions"] ?? [];
  if (!Array.isArray(triggers) || !Array.isArray(actions)) return [...problems, "automation: triggers and actions are lists"];
  if (triggers.length && !permissions.includes("automation:triggers")) problems.push("automation.triggers need the automation:triggers permission");
  if (actions.length && !permissions.includes("automation:actions")) problems.push("automation.actions need the automation:actions permission");
  if (triggers.length > AUTOMATION_LIMITS.triggers || actions.length > AUTOMATION_LIMITS.actions)
    problems.push(`automation: at most ${AUTOMATION_LIMITS.triggers} triggers and ${AUTOMATION_LIMITS.actions} actions`);
  for (const [kind, list, keys] of [["triggers", triggers, AUTOMATION_TRIGGER_KEYS], ["actions", actions, AUTOMATION_ACTION_KEYS]] as const) {
    const ids = objects(list).map((i) => i["id"]);
    if (new Set(ids).size !== ids.length) problems.push(`automation.${kind}: an id is used twice`);
    list.forEach((item: unknown, n: number) => {
      const where = `automation.${kind}.${n}`;
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        problems.push(`${where}: an object`);
        return;
      }
      const spec = item as Loose;
      for (const key of Object.keys(spec)) if (!has(keys, key)) problems.push(`${where}: unknown key ${key}`);
      if (!AUTOMATION_ID.test(String(spec["id"] ?? ""))) problems.push(`${where}.id: 1-40 lower-case letters, digits, _ or - (no dots)`);
      const label = spec["label"];
      if (typeof label !== "string" || label.trim().length < 1 || label.trim().length > 80) problems.push(`${where}.label: 1-80 characters`);
      if (String(spec["description"] ?? "").length > 500) problems.push(`${where}.description: at most 500 characters`);
      problems.push(...producedProblems(where, spec["produces"] ?? []));
      if (kind === "actions") problems.push(...actionProblems(where, spec));
    });
  }
  return problems;
}

function producedProblems(where: string, list: unknown): string[] {
  if (!Array.isArray(list) || list.length > AUTOMATION_LIMITS.fields) return [`${where}.produces: a list of at most ${AUTOMATION_LIMITS.fields}`];
  const problems: string[] = [];
  list.forEach((item: unknown, n: number) => {
    const spec = (item ?? {}) as Loose;
    if (!AUTOMATION_PRODUCED_PATH.test(String(spec["path"] ?? ""))) problems.push(`${where}.produces.${n}.path: a path like tagged or episode.title`);
    else if (!has(AUTOMATION_VALUE_TYPES, spec["type"] ?? "text")) problems.push(`${where}.produces.${n}.type: one of ${AUTOMATION_VALUE_TYPES.join(", ")}`);
  });
  return problems;
}

function actionProblems(where: string, action: Loose): string[] {
  const problems: string[] = [];
  const fields = action["fields"] ?? [];
  if (!Array.isArray(fields) || fields.length > AUTOMATION_LIMITS.fields) return [`${where}.fields: a list of at most ${AUTOMATION_LIMITS.fields}`];
  const keys = objects(fields).map((f) => f["key"]);
  if (new Set(keys).size !== keys.length) problems.push(`${where}: a field key is used twice`);
  fields.forEach((item: unknown, n: number) => {
    const here = `${where}.fields.${n}`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      problems.push(`${here}: an object`);
      return;
    }
    const spec = item as Loose;
    for (const key of Object.keys(spec)) if (!has(AUTOMATION_FIELD_KEYS, key)) problems.push(`${here}: unknown key ${key}`);
    const key = String(spec["key"] ?? "");
    if (!AUTOMATION_FIELD_KEY.test(key) || has(AUTOMATION_RESERVED_FIELD_KEYS, key))
      problems.push(`${here}.key: lower-case letters, digits and _ (not ${AUTOMATION_RESERVED_FIELD_KEYS.join(", ")})`);
    const type = spec["type"] ?? "text";
    if (!has(AUTOMATION_FIELD_TYPES, type)) problems.push(`${here}.type: one of ${AUTOMATION_FIELD_TYPES.join(", ")}`);
    if ((type === "select" || type === "multiselect") && !(Array.isArray(spec["options"]) && spec["options"].length)) problems.push(`${here}: ${String(type)} fields need options`);
    if (spec["secret"] && type !== "text") problems.push(`${here}: only text fields can be secret`);
    const showIf = spec["show_if"];
    if (showIf !== undefined && showIf !== null && (typeof showIf !== "object" || !keys.includes((showIf as Loose)["field"])))
      problems.push(`${here}.show_if: refers to another field of this action`);
  });
  const permission = action["permission"];
  if (permission !== undefined && permission !== null && !has(SONARA_PERMISSIONS, permission)) problems.push(`${where}.permission: unknown Sonara permission '${String(permission)}'`);
  const scopes = action["scopes"];
  if (scopes !== undefined && (!Array.isArray(scopes) || !scopes.length || scopes.some((s) => !has(AUTOMATION_SCOPES, s))))
    problems.push(`${where}.scopes: some of ${AUTOMATION_SCOPES.join(", ")}`);
  const timeout = action["timeout_ms"] ?? AUTOMATION_TIMEOUT_MS.default;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < AUTOMATION_TIMEOUT_MS.minimum || timeout > AUTOMATION_TIMEOUT_MS.maximum)
    problems.push(`${where}.timeout_ms: ${AUTOMATION_TIMEOUT_MS.minimum}-${AUTOMATION_TIMEOUT_MS.maximum} milliseconds`);
  for (const flag of ["destructive", "idempotent", "dry_run"] as const)
    if (flag in action && typeof action[flag] !== "boolean") problems.push(`${where}.${flag}: true or false`);
  return problems;
}
