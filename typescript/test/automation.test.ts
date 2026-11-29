import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  ACTION_PATH, AUTOMATION_CONTEXT_FIELDS, AUTOMATION_FIELD_TYPES, AUTOMATION_LIMITS, AUTOMATION_MAX_PAYLOAD_BYTES,
  AUTOMATION_MAX_RESPONSE_BYTES, AUTOMATION_SCOPES, AUTOMATION_TIMEOUT_MS, AUTOMATION_VALUE_TYPES, ActionError, EVENTS_PATH,
  SonaraAPIError, SonaraClient, checkManifest, field, option, produced, type Manifest,
} from "../src/index.js";
import {
  AUTOMATION_ACTION_KEYS, AUTOMATION_FIELD_KEY, AUTOMATION_FIELD_KEYS, AUTOMATION_ID, AUTOMATION_PRODUCED_PATH,
  AUTOMATION_RESERVED_FIELD_KEYS, AUTOMATION_RESERVED_PAYLOAD_KEYS, AUTOMATION_TRIGGER_KEYS, SONARA_PERMISSIONS,
} from "../src/automation.js";
import { Module } from "../src/module.js";
import { MockSonara, SonaraHarness } from "../src/testing.js";

const protocol = JSON.parse(readFileSync(new URL("../../../protocol/module-protocol-v1.json", import.meta.url), "utf8"));

function podcasts(): Module {
  const module = new Module("community.example.podcasts", { secret: null, apiKey: null, apiUrl: null });
  module.automationTrigger("new_episode", { label: "New episode", produces: [produced("title", "text", "Title")] });
  module.automationAction("tag", {
    label: "Tag the episode", fields: [field("tag", "Tag", "text", { required: true }), field("token", "Token", "text", { secret: true })],
    produces: [produced("tagged", "boolean", "Tagged")], dry_run: true, idempotent: true, timeout_ms: 5000,
  }, (request) => {
    if (request.dryRun) return { outputs: { tagged: false }, would: `Tag as ${String(request.config["tag"])}` };
    if (request.config["tag"] === "full") throw new ActionError("quota", "Out of quota.", { retry: true });
    ((module.state["tagged"] ??= []) as unknown[]).push([request.config["tag"], request.executionId, request.userId]);
    return { tagged: true };
  });
  module.automationAction("purge", { label: "Purge downloads", destructive: true, fields: [field("confirm_permanent", "Delete for good", "boolean")] }, () => {
    module.state["purged"] = true;
    return undefined;
  });
  module.automationAction("is_long", { label: "Is it long?", fields: [field("minutes", "Minutes", "number")], produces: [produced("matched", "boolean", "Matched")], dry_run: true },
    (request) => ({ matched: Number(request.config["minutes"] ?? 0) > 60 }));
  return module;
}

test("the automation section matches the protocol description", () => {
  const section = protocol.automation;
  assert.equal(section.id_pattern, AUTOMATION_ID.source);
  assert.equal(section.field_key_pattern, AUTOMATION_FIELD_KEY.source);
  assert.equal(section.produced_path_pattern, AUTOMATION_PRODUCED_PATH.source);
  assert.deepEqual([...AUTOMATION_FIELD_TYPES], section.field_types);
  assert.deepEqual([...AUTOMATION_FIELD_KEYS], section.field_keys);
  assert.deepEqual([...AUTOMATION_VALUE_TYPES], section.value_types);
  assert.deepEqual([...AUTOMATION_TRIGGER_KEYS], section.trigger_keys);
  assert.deepEqual([...AUTOMATION_ACTION_KEYS], section.action_keys);
  assert.deepEqual([...AUTOMATION_RESERVED_FIELD_KEYS], section.reserved_field_keys);
  assert.deepEqual([...AUTOMATION_SCOPES], section.scopes);
  assert.deepEqual([AUTOMATION_LIMITS.triggers, AUTOMATION_LIMITS.actions, AUTOMATION_LIMITS.fields], [section.max_triggers, section.max_actions, section.max_fields]);
  assert.deepEqual(AUTOMATION_TIMEOUT_MS, section.timeout_ms);
  assert.deepEqual(section.permissions, { triggers: "automation:triggers", actions: "automation:actions" });
  assert.equal(section.actions.path, ACTION_PATH);
  assert.equal(section.actions.signed, true);
  assert.deepEqual([...AUTOMATION_CONTEXT_FIELDS], section.actions.context_fields);
  assert.deepEqual(section.actions.response_fields, ["outputs", "would", "error"]);
  assert.equal(section.actions.max_response_bytes, AUTOMATION_MAX_RESPONSE_BYTES);
  assert.equal(section.events.path, EVENTS_PATH);
  assert.equal(section.events.scope, "automation:events");
  assert.deepEqual(section.events.fields, ["trigger", "payload", "user_id", "execution_id"]);
  assert.equal(section.events.max_payload_bytes, AUTOMATION_MAX_PAYLOAD_BYTES);
  assert.deepEqual([...AUTOMATION_RESERVED_PAYLOAD_KEYS], section.events.reserved_payload_keys);
  assert.deepEqual([...SONARA_PERMISSIONS], protocol.sonara_permissions);
  assert.deepEqual(protocol.permissions["automation:triggers"].scopes, ["automation:events"]);
});

test("actions are declared and handled like Sonara calls them", async () => {
  const module = podcasts();
  const section = module.automationManifest();
  assert.deepEqual(section.triggers.map((t) => t.id), ["new_episode"]);
  assert.deepEqual(section.actions.map((a) => [a.id, a.dry_run, a.destructive]), [["tag", true, false], ["purge", false, true], ["is_long", true, false]]);
  const harness = await SonaraHarness.create(module);
  assert.deepEqual(await harness.automation("tag", { tag: "news" }, { executionId: "ex1" }), { outputs: { tagged: true } });
  assert.deepEqual(module.state["tagged"], [["news", "ex1", "u1"]]);
  assert.deepEqual(await harness.automation("tag", { tag: "news" }, { dryRun: true }), { outputs: { tagged: false }, would: "Tag as news" });
  assert.equal((module.state["tagged"] as unknown[]).length, 1);
  assert.deepEqual(await harness.automation("tag", { tag: "full" }), { error: { code: "quota", message: "Out of quota.", retry: true } });
  assert.deepEqual(await harness.automation("is_long", { minutes: 75 }), { outputs: { matched: true } });
  const skipped = await harness.automation("purge", { confirm_permanent: true }, { dryRun: true });
  assert.deepEqual(skipped.outputs, {});
  assert.equal(module.state["purged"], undefined);
  assert.deepEqual(await harness.automation("purge", { confirm_permanent: true }), { outputs: {} });
  assert.equal(module.state["purged"], true);
  assert.equal((await harness.automation("nope")).error.code, "unknown_action");
  const unsigned = await harness.call("POST", "/automation/actions/tag", { action: "tag", config: { tag: "x" } }, { signed: false });
  assert.equal(unsigned.status, 401);
});

test("checkManifest checks the automation section", () => {
  const module = podcasts();
  const manifest: Manifest = { id: module.id, name: "Podcasts", version: "1.0.0", sonara_api_version: "1", runtime: "container",
    entrypoint: "http://podcasts:8080", automation: module.automationManifest() };
  assert.deepEqual(checkManifest(manifest), ["automation.triggers need the automation:triggers permission", "automation.actions need the automation:actions permission"]);
  manifest.permissions = ["automation:triggers", "automation:actions"];
  assert.deepEqual(checkManifest(manifest), []);
  const broken = JSON.parse(JSON.stringify(module.automationManifest()));
  broken.actions[0].id = "has.dot";
  broken.actions[0].fields.push(field("retry", "Retry"), field("mode", "Mode", "select"), { key: "when", label: "When", type: "condition" });
  broken.actions[1].permission = "flow.nonsense";
  broken.actions[1].timeout_ms = 90_000;
  broken.actions[2].fields[0].show_if = { field: "ghost", equals: 1 };
  broken.triggers.push({ ...broken.triggers[0] });
  broken.triggers[0].produces.push(produced("Bad Path", "text", "x"));
  manifest.automation = broken;
  const problems = checkManifest(manifest);
  for (const expected of ["automation.triggers: an id is used twice", "automation.actions.0.id", "automation.actions.0.fields.2.key",
    "automation.actions.0.fields.3: select fields need options", "automation.actions.0.fields.4.type", "automation.actions.1.permission",
    "automation.actions.1.timeout_ms", "automation.actions.2.fields.0.show_if", "automation.triggers.0.produces.1.path"])
    assert.ok(problems.some((p) => p.startsWith(expected)), expected);
  assert.deepEqual(field("mode", "Mode", "select", { options: [option("a", "A")] }).options, [{ value: "a", label: "A" }]);
  const staticModule: Manifest = { id: module.id, name: "Podcasts", version: "1.0.0", sonara_api_version: "1", runtime: "static",
    automation: { triggers: [], actions: [] } };
  assert.deepEqual(checkManifest(staticModule), ["a static module has no service, so it can't have: automation"]);
});

test("firing triggers through the mock server", async () => {
  const module = podcasts();
  const sonara = await MockSonara.start();
  try {
    sonara.triggers = new Set(["new_episode"]);
    module.apiKey = sonara.apiKey;
    module.apiUrl = `${sonara.url}/api/v1`;
    const answer = await module.fire("new_episode", { title: "Ep. 1" }, { executionId: "ex1" });
    assert.equal(answer["accepted"], true);
    assert.deepEqual({ ...sonara.fired[0], event_id: null }, { event_id: null, trigger: "new_episode", payload: { title: "Ep. 1" }, user_id: null, execution_id: "ex1" });
    const client = new SonaraClient(`${sonara.url}/api/v1`, { apiKey: sonara.apiKey });
    await assert.rejects(client.fireTrigger("other"), (error: unknown) => error instanceof SonaraAPIError && error.status === 422);
    await assert.rejects(client.fireTrigger("new_episode", { user_id: "x" }), (error: unknown) => error instanceof SonaraAPIError && error.status === 422);
    await assert.rejects(client.fireTrigger("new_episode", { blob: "x".repeat(70_000) }), (error: unknown) => error instanceof SonaraAPIError && error.status === 413);
    assert.equal((await client.fireTrigger("new_episode", {}, { userId: "u2" }))["accepted"], true);
    assert.equal(sonara.fired.at(-1)?.user_id, "u2");
  } finally {
    await sonara.stop();
  }
});
