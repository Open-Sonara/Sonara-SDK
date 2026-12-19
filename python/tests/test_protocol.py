"""The SDK's vocabularies and signature match Sonara's module protocol description (protocol/)."""

from __future__ import annotations

import json
from pathlib import Path

from sonara_sdk import manifest, sign, ui
from sonara_sdk.manifest import CAPABILITIES, EVENTS, FRONTEND_KEYS, PERMISSIONS, UNSUPPORTED_CAPABILITIES

PROTOCOL = json.loads((Path(__file__).resolve().parents[2] / "protocol" / "module-protocol-v1.json").read_text("utf-8"))


def test_vocabularies() -> None:
    assert PROTOCOL["protocol_version"] == "1"
    assert set(PROTOCOL["permissions"]) == PERMISSIONS
    assert set(PROTOCOL["events"]) == EVENTS
    assert set(PROTOCOL["capabilities"]) == CAPABILITIES
    assert {c for c, v in PROTOCOL["capabilities"].items() if not v["supported"]} == UNSUPPORTED_CAPABILITIES
    assert list(PROTOCOL["frontend_keys"]) == list(FRONTEND_KEYS)
    assert list(PROTOCOL["runtimes"]) == list(manifest.RUNTIMES)


def test_slots_markers_and_components() -> None:
    assert {name: (v["context"], v["needs"]) for name, v in PROTOCOL["slots"].items()} == manifest.SLOTS
    markers = PROTOCOL["markers"]
    assert list(markers["kinds"]) == list(manifest.MARKER_KINDS)
    assert (markers["max_markers"], markers["max_ranges"]) == (manifest.MAX_MARKERS, manifest.MAX_RANGES)
    components = PROTOCOL["components"]
    assert components["needs"] == "ui:custom_code"
    assert list(components["targets"]) == list(manifest.COMPONENT_TARGETS)
    assert list(components["capabilities"]) == list(manifest.COMPONENT_CAPABILITIES)
    assert set(components["listening_capabilities"]) == manifest.LISTENING_CAPABILITIES
    assert sorted(components["asset_types"]) == sorted(manifest.ASSET_TYPES)
    assert (components["max_files"], components["max_file_bytes"], components["max_total_bytes"]) == (
        manifest.MAX_ASSET_FILES, manifest.MAX_ASSET_BYTES, manifest.MAX_ASSETS_TOTAL)  # fmt: skip


def test_block_helpers_cover_every_block_type() -> None:
    made = [ui.heading("h"), ui.text("t"), ui.stats(("a", "1")), ui.list_(ui.item("x")), ui.table(["a"], [["1"]]),
            ui.tracks("t1"), ui.badge("b"), ui.link("l", "/x"), ui.button("b", "go"), ui.divider(), ui.chips("FLAC"),
            ui.properties(("Label", "Columbia")), ui.progress("Scanned", 42), ui.callout("Heads up"),
            ui.albums("a1"), ui.artists("r1"), ui.input_("note", "Save"),
            ui.columns([ui.heading("Left")], [ui.text("Right")])]  # fmt: skip
    assert [b["type"] for b in made] == PROTOCOL["block_types"]
    assert set(PROTOCOL["badge_tones"]) == {"neutral", "good", "warning", "bad"}
    answer = ui.markers([ui.marker(1, "m", kind) for kind in PROTOCOL["markers"]["kinds"]], [ui.range_(0, 1, "r")])
    assert [m["kind"] for m in answer["markers"]] == PROTOCOL["markers"]["kinds"]


def test_signature_vector() -> None:
    assert "query string" in PROTOCOL["signature"]["path"]
    v = PROTOCOL["signature"]["vector"]
    assert sign(v["secret"], v["timestamp"], v["method"], v["path"], v["body"].encode()) == v["signature"]


def test_rules_match_the_protocol() -> None:
    from sonara_sdk import manifest as m

    components = PROTOCOL["components"]
    assert components["asset_content_types"] == m.ASSET_TYPES
    assert m.ASSET_PATH.pattern == components["asset_path_pattern"]
    height = components["height"]
    assert (height["minimum"], height["maximum"], height["default"]) == m.COMPONENT_HEIGHT
    refresh = PROTOCOL["refresh_s"]
    assert (refresh["minimum"], refresh["maximum"], refresh["default"]) == m.REFRESH_S
    assert list(m.CONTENT_GROUPS) == PROTOCOL["content_groups"]
    assert list(m.SOURCE_ONLY_GROUPS) == PROTOCOL["source_only_groups"]
    assert list(m.STATIC_FORBIDDEN) == PROTOCOL["static"]["forbidden"]
    assert list(m.STATIC_PERMISSIONS) == PROTOCOL["static"]["permissions"]


def test_module_data_and_realtime_sections() -> None:
    from sonara_sdk import manifest as m

    assert list(PROTOCOL["provider_operations"]) == list(m.PROVIDER_OPERATIONS)
    videos = PROTOCOL["music_videos"]
    assert videos["operation"] in m.PROVIDER_OPERATIONS and videos["capability"] == "music_videos"
    assert (list(videos["hosts"]), list(videos["kinds"]), videos["max_videos"]) == (
        list(m.MUSIC_VIDEO_HOSTS), list(m.VIDEO_KINDS), m.MAX_VIDEOS)  # fmt: skip
    assert list(PROTOCOL["module_only_scopes"]) == list(m.MODULE_ONLY_SCOPES)
    config = PROTOCOL["config_schema"]
    assert m.CONFIG_KEY.pattern == config["key_pattern"] and config["max_fields"] == m.MAX_CONFIG_FIELDS
    assert list(config["fields"]) == list(m.CONFIG_FIELDS)
    assert list(PROTOCOL["config_field_types"]) == list(m.CONFIG_FIELD_TYPES)
    assert (config["title_max"], config["description_max"], config["enum_max"], config["pattern_max"]) == (
        m.CONFIG_TITLE_MAX, m.CONFIG_DESCRIPTION_MAX, m.CONFIG_ENUM_MAX, m.CONFIG_PATTERN_MAX)  # fmt: skip
    assert (config["max_length"]["minimum"], config["max_length"]["maximum"]) == m.CONFIG_MAX_LENGTH
    panels = PROTOCOL["settings_panels"]
    assert panels == {"source": "optional", "component": False, "without_source": "config_schema"}
    assert list(m.OPTIONAL_SOURCE_GROUPS) == ["settings_panels"]
    activation = PROTOCOL["activation"]
    assert activation["signed"] is True and activation["pre_shared_secret"] == "SONARA_MODULE_SECRET"
    assert activation["insecure_flag"] == "SONARA_INSECURE_ACTIVATION"
    assert PROTOCOL["inbox_upload"]["path"] == "/api/v1/inbox/uploads"
    assert PROTOCOL["inbox_upload"]["needs"] in m.PERMISSIONS and PROTOCOL["analysis"]["needs"] in m.PERMISSIONS
    assert PROTOCOL["analysis"]["path"] == "/api/v1/tracks/{track_id}/analysis/module"
    realtime = PROTOCOL["realtime"]
    assert (realtime["websocket"], realtime["sse"]) == ("/api/v1/ws", "/api/v1/events")
    from sonara_sdk.testing import CHANNELS

    assert list(realtime["channels"]) == list(CHANNELS)


def test_storage_section() -> None:
    from sonara_sdk import storage

    section = PROTOCOL["storage"]
    assert (section["needs"], section["capability"]) == (storage.PERMISSION, storage.CAPABILITY)
    assert storage.PERMISSION in PROTOCOL["permissions"] and PROTOCOL["capabilities"][storage.CAPABILITY]["supported"]
    assert storage.KEY.pattern == section["key_pattern"] and section["max_providers"] == storage.MAX_PROVIDERS
    assert list(section["provider_keys"]) == list(storage.PROVIDER_KEYS)
    assert list(section["capabilities"]) == list(storage.CAPABILITIES)
    assert list(section["required_capabilities"]) == list(storage.REQUIRED_CAPABILITIES)
    assert (section["name_max"], section["description_max"]) == (storage.NAME_MAX, storage.DESCRIPTION_MAX)
    assert section["max_object_mb"]["maximum"] == storage.MAX_OBJECT_MB
    assert section["max_key_bytes"] == storage.MAX_KEY_BYTES
    calls = section["calls"]
    assert {name: call["path"] for name, call in calls.items()} == {
        **{op: storage.PATH.format(key="{key}", operation=op) for op in storage.JSON_OPERATIONS},
        "read": storage.PATH.format(key="{key}", operation="read"),
        "write": storage.PATH.format(key="{key}", operation="objects"),
    }
    assert calls["list"]["max_limit"] == storage.MAX_LIST
    assert (calls["write"]["method"], calls["write"]["header"]) == ("PUT", storage.REQUEST_HEADER)
    assert list(calls["write"]["header_fields"]) == list(storage.REQUEST_FIELDS)
    assert list(section["object_fields"]) == list(storage.OBJECT_FIELDS)
    assert section["errors"] == storage.ERRORS
    assert section["max_json_response_bytes"] == storage.MAX_JSON_RESPONSE


def test_version_types_section() -> None:
    from sonara_sdk import versions
    from sonara_sdk.manifest import MODULE_ONLY_SCOPES

    section = PROTOCOL["version_types"]
    assert section["needs"] == versions.PERMISSION and versions.PERMISSION in PROTOCOL["permissions"]
    assert PROTOCOL["permissions"][versions.PERMISSION]["scopes"] == [versions.PERMISSION]
    assert versions.PERMISSION in MODULE_ONLY_SCOPES
    assert list(section["keys"]) == list(versions.KEYS)
    assert versions.SLUG.pattern == section["slug_pattern"]
    assert list(section["categories"]) == list(versions.CATEGORIES)
    assert (section["max_types"], section["max_keywords"]) == (versions.MAX_TYPES, versions.MAX_KEYWORDS)
    assert "never patterns" in section["keywords"] and f"up to {versions.KEYWORD_MAX} characters" in section["keywords"]
    assert list(section["inactive_when"]) == list(versions.INACTIVE_WHEN)
    assign = section["assign"]
    assert (assign["path"], list(assign["methods"]), assign["scope"]) == (
        versions.ASSIGN_PATH, list(versions.ASSIGN_METHODS), versions.PERMISSION)  # fmt: skip
    assert list(assign["fields"]) == list(versions.ASSIGN_FIELDS)
    assert list(assign["type_fields"]) == list(versions.TYPE_FIELDS)
    assert (assign["max_types"], assign["origin"]) == (versions.MAX_ASSIGNED, "module")
    assert str(versions.AUTO_CONFIRM) in assign["confirmed_from"]
    new = ["track.alternative_imported", "track.original_discovered", "track.alternative_version_discovered",
           "track.relationship_established", "track.relationship_review_requested"]  # fmt: skip
    assert {e: PROTOCOL["events"][e]["needs"] for e in new} == dict.fromkeys(new, "library:read")
    assert PROTOCOL["events"]["track.alternative_version_discovered"]["scope"] == "user"


def test_watch_targets_section() -> None:
    from sonara_sdk import manifest as m

    section = PROTOCOL["watch_targets"]
    assert (section["needs"], section["capability"]) == (m.WATCH_TARGETS_PERMISSION, m.WATCH_TARGETS_CAPABILITY)
    assert m.WATCH_TARGETS_PERMISSION in PROTOCOL["permissions"]
    assert PROTOCOL["permissions"][m.WATCH_TARGETS_PERMISSION]["scopes"] == []
    assert list(PROTOCOL["provider_capabilities"]) == list(m.PROVIDER_CAPABILITIES)
    assert section["operation"] == "watch_check" and section["operation"] in m.PROVIDER_OPERATIONS
    assert list(section["keys"]) == list(m.WATCH_TARGET_KEYS)
    assert m.WATCH_TARGET_KEY.pattern == section["key_pattern"]
    assert list(section["field_types"]) == list(m.CONFIG_FIELD_TYPES)
    assert (section["max_types"], section["max_fields"], section["max_items"]) == (
        m.MAX_WATCH_TARGETS, m.MAX_WATCH_TARGET_FIELDS, m.MAX_WATCH_ITEMS)  # fmt: skip
    interval = section["interval_minutes"]
    assert (interval["minimum"], interval["maximum"], interval["default"]) == m.WATCH_INTERVAL_MINUTES
    assert list(section["request_fields"]) == list(m.WATCH_REQUEST_FIELDS)
    assert list(section["response_fields"]) == list(m.WATCH_RESPONSE_FIELDS)
    assert list(section["item_fields"]) == list(m.WATCH_ITEM_FIELDS)
    assert list(section["item_kinds"]) == list(m.WATCH_ITEM_KINDS)
    assert section["target_kind"] == "module" and "never who watches it" in section["privacy"]
    system = ["watch.release_date_changed", "watch.release_delayed", "watch.release_cancelled",
              "watch.release_available", "watch.catalog_changed", "watch.collaboration_discovered",
              "watch.music_video_discovered", "watch.monitoring_failed", "watch.quota_reached"]  # fmt: skip
    user = ["watch.monitoring_paused", "watch.monitoring_resumed", "watch.release_approaching", "watch.release_due",
            "watch.discovery_matched", "watch.playlist_changed"]  # fmt: skip
    assert {e: (PROTOCOL["events"][e]["scope"], PROTOCOL["events"][e]["needs"]) for e in system + user} == {
        **dict.fromkeys(system, ("system", "library:read")),
        **dict.fromkeys(user, ("user", "library:read")),
    }
    assert PROTOCOL["realtime"]["channels"]["watch"] == "library:read"


def test_watch_targets_checked_offline() -> None:
    from sonara_sdk.manifest import Manifest

    base = {"id": "community.example.labels", "name": "Labels", "version": "1.0.0",
            "entrypoint": "http://labels:8080", "permissions": ["watch:targets"],
            "provider": {"name": "Labels", "capabilities": ["watch_targets"]}}  # fmt: skip
    good = {
        "key": "label_feed",
        "label": "Label newsletter",
        "description": "New releases of a label",
        "fields": {"label": {"type": "string", "title": "Label", "required": True}},
        "min_interval_minutes": 720,
    }
    assert Manifest.from_dict({**base, "watch_targets": [good]}).check() == []
    assert Manifest.from_dict(base).check() == [
        "permissions: watch:targets needs watch_targets",
        "provider.capabilities: watch_targets needs watch_targets",
    ]
    problems = Manifest.from_dict(
        {
            **base,
            "permissions": [],
            "provider": {"name": "x", "capabilities": []},
            "watch_targets": [
                good,
                {
                    **good,
                    "fields": {"token": {"type": "string", "title": "Token", "secret": True}},
                    "min_interval_minutes": 5,
                },
            ],
        }
    ).check()
    assert "watch_targets need the watch:targets permission" in problems
    assert "watch_targets need a provider with the watch_targets capability" in problems
    assert "watch_targets: a key is used twice" in problems
    assert any("never secret" in p for p in problems)
    assert "watch_targets[1].min_interval_minutes: 60-10080" in problems
    bad_key = Manifest.from_dict({**base, "watch_targets": [{"key": "Label", "label": "", "extra": 1}]}).check()
    assert {"watch_targets[0]: unknown field extra", "watch_targets[0].label: 1-60 characters"} <= set(bad_key)
    assert any(p.startswith("watch_targets[0].key") for p in bad_key)


def test_migration_adapters_section() -> None:
    from sonara_sdk import manifest as m
    from sonara_sdk.testing import SESSION_CHANNELS, MockSonara

    section = PROTOCOL["migration_adapters"]
    assert (section["needs"], section["capability"]) == (m.MIGRATION_PERMISSION, m.MIGRATION_CAPABILITY)
    assert PROTOCOL["permissions"][m.MIGRATION_PERMISSION]["scopes"] == []
    assert PROTOCOL["capabilities"][m.MIGRATION_CAPABILITY]["supported"] is True
    assert list(section["keys"]) == list(m.MIGRATION_ADAPTER_KEYS)
    assert m.MIGRATION_ADAPTER_KEY.pattern == section["key_pattern"]
    assert (section["adapter_id"], section["adapter_id_max"]) == ("module:<module id>:<key>", m.MIGRATION_ADAPTER_MAX)
    assert list(section["scopes"]) == list(m.MIGRATION_SCOPES)
    assert list(section["field_types"]) == list(m.CONFIG_FIELD_TYPES)
    assert (section["max_adapters"], section["max_limitations"]) == (
        m.MAX_MIGRATION_ADAPTERS, m.MAX_MIGRATION_LIMITATIONS)  # fmt: skip
    assert list(section["categories"]) == list(m.MIGRATION_CATEGORIES)
    assert list(section["category_keys"]) == list(m.MIGRATION_CATEGORY_KEYS)
    assert list(section["declared_levels"]) == list(m.MIGRATION_SUPPORT_LEVELS)
    assert section["path"] == PROTOCOL["request_prefix"] + m.MIGRATION_PATH
    assert list(section["operation_names"]) == list(section["operations"]) == list(m.MIGRATION_OPERATIONS)
    assert {op: tuple(spec["request"]) for op, spec in section["operations"].items()} == m.MIGRATION_REQUEST_FIELDS
    assert {op: tuple(spec["response"]) for op, spec in section["operations"].items()} == m.MIGRATION_RESPONSE_FIELDS
    assert section["operations"]["records"]["limit"] == m.MIGRATION_RECORDS_LIMIT
    assert (section["timeout_s"], section["max_json_response_bytes"]) == (
        m.MIGRATION_TIMEOUT_S, m.MIGRATION_MAX_JSON_RESPONSE)  # fmt: skip
    assert set(section["category_records"]) == set(m.MIGRATION_CATEGORIES) - set(m.MIGRATION_BUNDLE_ONLY)
    assert set(section["category_records"].values()) <= set(section["record_types"])
    assert list(section["bundle_only_categories"]) == list(m.MIGRATION_BUNDLE_ONLY)
    events = ["migration.created", "migration.preview_completed", "migration.approved", "migration.started",
              "migration.stage_completed", "migration.records_imported", "migration.match_required",
              "migration.paused", "migration.resumed", "migration.quota_reached", "migration.completed",
              "migration.partially_completed", "migration.failed", "migration.rollback_started",
              "migration.rollback_completed", "migration.sync_completed"]  # fmt: skip
    assert [e for e in PROTOCOL["events"] if e.startswith("migration.")] == events
    assert {e: (PROTOCOL["events"][e]["scope"], PROTOCOL["events"][e]["needs"]) for e in events} == dict.fromkeys(
        events, ("user", "library:read")
    )
    channels = PROTOCOL["realtime"]["channels"]
    assert channels["migration"] == "session"
    assert list(SESSION_CHANNELS) == [c for c, needs in channels.items() if needs == "session"]
    assert MockSonara().channels == set(channels) - set(SESSION_CHANNELS)  # the mock answers an API key


def test_vault_events_and_channel() -> None:
    """Sonara Vault (Phase 40): sixteen system events (events:subscribe) and the session-only vault channel."""
    from sonara_sdk.manifest import EVENTS
    from sonara_sdk.testing import SESSION_CHANNELS, MockSonara

    events = ["vault.backup_started", "vault.backup_completed", "vault.backup_failed", "vault.backup_overdue",
              "vault.verification_completed", "vault.verification_failed", "vault.restore_test_completed",
              "vault.restore_test_failed", "vault.recovery_point_created", "vault.recovery_point_expiring",
              "vault.retention_threshold_reached", "vault.backup_quota_reached",
              "vault.recovery_objective_violated", "vault.restore_completed", "vault.restore_failed",
              "vault.protection_blocked"]  # fmt: skip
    assert [e for e in PROTOCOL["events"] if e.startswith("vault.")] == events
    assert set(events) <= set(EVENTS)
    assert {e: (PROTOCOL["events"][e]["scope"], PROTOCOL["events"][e]["needs"]) for e in events} == dict.fromkeys(
        events, ("system", "events:subscribe")
    )
    assert PROTOCOL["realtime"]["channels"]["vault"] == "session" and "vault" in SESSION_CHANNELS
    assert "vault" not in MockSonara().channels  # API keys never reach Vault's channel


def test_timemachine_events_and_channel() -> None:
    """Sonara Time Machine (Phase 41): ten events about the person (statistics:read) and the session-only channel."""
    from sonara_sdk.manifest import EVENTS
    from sonara_sdk.testing import SESSION_CHANNELS, MockSonara

    events = ["timemachine.memory_available", "timemachine.anniversary_reached",
              "timemachine.forgotten_favorite_discovered", "timemachine.era_detected",
              "timemachine.chapter_created", "timemachine.milestone_discovered",
              "timemachine.historical_mix_generated", "timemachine.historical_recording_missing",
              "timemachine.history_import_completed", "timemachine.memory_rediscovered"]  # fmt: skip
    assert [e for e in PROTOCOL["events"] if e.startswith("timemachine.")] == events
    assert set(events) <= set(EVENTS)
    assert {e: (PROTOCOL["events"][e]["scope"], PROTOCOL["events"][e]["needs"]) for e in events} == dict.fromkeys(
        events, ("user", "statistics:read")
    )
    assert PROTOCOL["realtime"]["channels"]["timemachine"] == "session" and "timemachine" in SESSION_CHANNELS
    assert "timemachine" not in MockSonara().channels  # API keys never reach Time Machine's channel


def test_blend_events_channel_and_section() -> None:
    """Sonara Blend (Phase 42): fourteen events about Blends people are in (playlists:read), the session-only channel,
    the blend:extend permission and the blend_extensions section with its calls."""
    from sonara_sdk import blend
    from sonara_sdk import manifest as m
    from sonara_sdk.testing import SESSION_CHANNELS, MockSonara

    events = ["blend.created", "blend.member_joined", "blend.member_left", "blend.refreshed",
              "blend.generation_failed", "blend.track_suggested", "blend.track_approved", "blend.shared_favorite",
              "blend.compatibility_reached", "blend.discovery_liked", "blend.track_unavailable",
              "blend.track_available", "blend.milestone_reached", "blend.recap_ready"]  # fmt: skip
    assert [e for e in PROTOCOL["events"] if e.startswith("blend.")] == events
    assert set(events) <= EVENTS
    assert {e: (PROTOCOL["events"][e]["scope"], PROTOCOL["events"][e]["needs"]) for e in events} == dict.fromkeys(
        events, ("user", "playlists:read")
    )
    assert PROTOCOL["realtime"]["channels"]["blend"] == "session" and "blend" in SESSION_CHANNELS
    assert "blend" not in MockSonara().channels  # API keys never reach Blend's channel
    section = PROTOCOL["blend_extensions"]
    assert section["needs"] == m.BLEND_PERMISSION == blend.PERMISSION and m.BLEND_PERMISSION in PERMISSIONS
    assert section["version"] == blend.VERSION
    assert list(section["keys"]) == list(m.BLEND_EXTENSION_KEYS)
    assert section["key_pattern"] == m.BLEND_EXTENSION_KEY.pattern
    assert list(section["field_types"]) == list(m.CONFIG_FIELD_TYPES)
    assert (section["max_extensions"], section["max_fields"]) == (m.MAX_BLEND_EXTENSIONS, m.MAX_BLEND_EXTENSION_FIELDS)
    timeout = section["timeout_ms"]
    assert (timeout["minimum"], timeout["maximum"], timeout["default"]) == m.BLEND_TIMEOUT_MS
    assert section["path"] == PROTOCOL["request_prefix"] + m.BLEND_PATH
    assert list(section["request_fields"]) == list(blend.REQUEST_FIELDS)
    assert list(section["blend_fields"]) == list(blend.BLEND_FIELDS)
    assert list(section["one_per_blend"]) == list(blend.ONE_PER_BLEND)
    kinds = section["kinds"]
    assert {k: v["operation"] for k, v in kinds.items()} == m.BLEND_KINDS
    assert {k: tuple(v["request"]) for k, v in kinds.items()} == blend.KIND_REQUEST_FIELDS
    assert {k: tuple(v["response"]) for k, v in kinds.items()} == blend.RESPONSE_FIELDS
    personal = kinds[m.BLEND_PERSONAL_KIND]
    assert personal["personal"] is True and tuple(personal["request_fields"]) == blend.TASTE_PROFILE_REQUEST_FIELDS
    assert tuple(personal["item_fields"]) == blend.KNOWN_FIELDS and personal["header"].startswith("X-Sonara-User")
    assert [k for k, v in kinds.items() if v.get("personal")] == [blend.PERSONAL]
    assert list(kinds["compatibility"]["categories"]) == list(blend.COMPATIBILITY_CATEGORIES)
    assert tuple(kinds["compatibility"]["pair_fields"]) == blend.PAIR_FIELDS
    assert list(kinds["voting"]["votes"]) == list(blend.VOTES)
    assert tuple(kinds["voting"]["recording_fields"]) == blend.VOTED_RECORDING_FIELDS
    assert (tuple(kinds["statistics"]["card_fields"]), kinds["statistics"]["max_cards"]) == (
        blend.CARD_FIELDS, blend.MAX_CARDS)  # fmt: skip
    challenge = kinds["challenge"]
    assert (tuple(challenge["question_fields"]), challenge["max_options"], challenge["max_questions"]) == (
        blend.QUESTION_FIELDS, blend.MAX_OPTIONS, blend.MAX_QUESTIONS)  # fmt: skip
    artwork = kinds["artwork"]
    assert (artwork["size"]["minimum"], artwork["size"]["maximum"]) == blend.IMAGE_SIZES
    assert artwork["max_json_response_bytes"] == blend.MAX_ARTWORK_RESPONSE
    assert section["max_json_response_bytes"] == blend.MAX_JSON_RESPONSE
    assert tuple(section["recordings"]["fields"]) == blend.RECORDING_FIELDS
    assert section["recordings"]["max"] == blend.MAX_RECORDINGS
    people = section["participants"]
    assert tuple(people["fields"]) == blend.PARTICIPANT_FIELDS
    assert {k: tuple(v) for k, v in people["parts"].items()} == blend.PARTS
    assert people["top"] == blend.TOP
    assert {k: tuple(v) for k, v in people["switches"].items()} == blend.SWITCHES


def test_insights_events_channel_and_section() -> None:
    """Sonara Insights (Phase 43): seven events about a person's own listening and reports (statistics:read) and one about
    the library (a system event), the session-only channel, the insights:extend permission and the insights_extensions
    section with its calls."""
    from sonara_sdk import insights
    from sonara_sdk import manifest as m
    from sonara_sdk.testing import SESSION_CHANNELS, MockSonara

    personal = ["insights.milestone_reached", "insights.streak_reached", "insights.favorite_artist_changed",
                "insights.genre_discovered", "insights.report_ready", "insights.report_failed",
                "insights.export_ready"]  # fmt: skip
    events = {e: (v["scope"], v["needs"]) for e, v in PROTOCOL["events"].items() if e.startswith("insights.")}
    assert events == {**dict.fromkeys(personal, ("user", "statistics:read")),
                      "insights.completeness_dropped": ("system", "events:subscribe")}  # fmt: skip
    assert set(events) <= EVENTS
    assert PROTOCOL["realtime"]["channels"]["insights"] == "session" and "insights" in SESSION_CHANNELS
    assert "insights" not in MockSonara().channels  # API keys never reach Insights' channel
    section = PROTOCOL["insights_extensions"]
    assert section["needs"] == m.INSIGHTS_PERMISSION == insights.PERMISSION and m.INSIGHTS_PERMISSION in PERMISSIONS
    assert section["minimum_sonara_version"] == ".".join(str(part) for part in m.INSIGHTS_SINCE)
    assert section["version"] == insights.VERSION
    assert list(section["keys"]) == list(m.INSIGHTS_EXTENSION_KEYS)
    assert section["key_pattern"] == m.INSIGHTS_EXTENSION_KEY.pattern
    assert list(section["field_types"]) == list(m.CONFIG_FIELD_TYPES)
    assert (section["max_extensions"], section["max_fields"]) == (
        m.MAX_INSIGHTS_EXTENSIONS, m.MAX_INSIGHTS_EXTENSION_FIELDS)  # fmt: skip

    def span(values: dict[str, int]) -> tuple[int, int, int]:
        return values["minimum"], values["maximum"], values["default"]

    assert span(section["refresh_hours"]) == m.INSIGHTS_REFRESH_HOURS
    assert span(section["timeout_ms"]) == m.INSIGHTS_TIMEOUT_MS
    assert section["path"] == PROTOCOL["request_prefix"] + m.INSIGHTS_PATH
    assert list(section["request_fields"]) == list(insights.REQUEST_FIELDS)
    scopes = section["scopes"]
    assert (tuple(scopes["kinds"]), tuple(scopes["values"])) == (m.INSIGHTS_SCOPED, m.INSIGHTS_SCOPES)
    assert tuple(scopes["server_permissions"]) == m.INSIGHTS_READERS
    assert scopes["server_default"] == m.INSIGHTS_READERS[0]
    assert {s: {i: v["needs"] for i, v in names.items()} for s, names in section["inputs"].items()} == m.INSIGHTS_INPUTS
    most = {i: v["max"] for names in section["inputs"].values() for i, v in names.items() if v["max"] is not None}
    assert most == insights.TOP
    assert {i: tuple(v) for i, v in section["input_fields"].items()} == insights.INPUT_FIELDS
    assert section["dimension_needs"] == m.INSIGHTS_LABELS_NEED
    kinds = section["kinds"]
    assert {k: v["operation"] for k, v in kinds.items()} == m.INSIGHTS_KINDS
    assert {k: tuple(v["request"]) for k, v in kinds.items()} == insights.KIND_REQUEST_FIELDS
    assert {k: tuple(v["response"]) for k, v in kinds.items()} == insights.RESPONSE_FIELDS
    metric, dimension, billing, export = (kinds[k] for k in ("metric", "dimension", "billing", "export"))
    assert (tuple(metric["units"]), tuple(metric["combine"])) == (m.INSIGHTS_UNITS, m.INSIGHTS_COMBINE)
    assert (span(metric["first_days"]), metric["again_days"]) == (m.INSIGHTS_FIRST_DAYS, insights.AGAIN_DAYS)
    assert tuple(metric["value_fields"]) == insights.VALUE_FIELDS
    assert tuple(dimension["recording_fields"]) == insights.RECORDING_FIELDS
    assert tuple(dimension["value_fields"]) == insights.LABEL_FIELDS
    assert dimension["label_id_pattern"] == insights.LABEL_ID.pattern
    assert (dimension["max_labels"], dimension["max_recordings"]) == (insights.MAX_LABELS, insights.MAX_RECORDINGS)
    assert dimension["max_labels_per_recording"] == insights.MAX_LABELS_PER_RECORDING
    for kind in ("widget", "report"):
        assert tuple(kinds[kind]["blocks"]) == insights.BLOCKS
        assert kinds[kind]["max_blocks"] == insights.MAX_BLOCKS[kind]
        assert kinds[kind]["max_charts"] == insights.MAX_CHARTS[kind]
    assert (tuple(billing["provider_fields"]), tuple(billing["charge_fields"])) == (
        insights.PROVIDER_FIELDS, insights.CHARGE_FIELDS)  # fmt: skip
    assert (billing["max_charges"], billing["days"]) == (insights.MAX_CHARGES, insights.BILLING_DAYS)
    assert tuple(export["column_fields"]) == insights.COLUMN_FIELDS and export["files"] == m.INSIGHTS_FILES
    assert (export["max_file_bytes"], export["max_rows"]) == (insights.MAX_FILE_BYTES, insights.MAX_ROWS)
    chart = section["chart"]
    assert (tuple(chart["fields"]), tuple(chart["along"])) == (insights.CHART_FIELDS, insights.ALONG)
    assert tuple(chart["units"]) == insights.UNITS and chart["max_points"] == insights.MAX_POINTS
    assert {k: (v["series"][1], v["time_only"]) for k, v in chart["charts"].items()} == insights.CHARTS
    assert section["max_json_response_bytes"] == {"usual": insights.MAX_JSON_RESPONSE,
                                                  "export": insights.MAX_EXPORT_RESPONSE}  # fmt: skip
    assert section["header"].startswith("X-Sonara-User")


def test_migration_adapters_checked_offline() -> None:
    from sonara_sdk.manifest import Manifest

    base = {"id": "community.example.navidrome", "name": "Navidrome migration", "version": "1.0.0",
            "entrypoint": "http://navidrome-migration:8080", "permissions": ["migration:adapter"],
            "capabilities": ["migration_integration"]}  # fmt: skip
    good = {
        "key": "navidrome",
        "name": "Navidrome",
        "description": "Playlists, favorites and play counts from a Navidrome server",
        "scope": "personal",
        "config_schema": {
            "url": {"type": "string", "title": "Server address", "required": True},
            "password": {"type": "string", "title": "Password", "secret": True},
        },
        "categories": {
            "playlists": {"support": "full", "incremental": True},
            "play_counts": {"support": "partial", "reason": "Navidrome keeps no skip counts"},
            "history": {"support": "unsupported", "reason": "Navidrome keeps play counts, not individual plays"},
        },
        "supported_versions": "0.50 and later",
        "limitations": ["Smart playlists arrive as their current tracks"],
    }
    assert Manifest.from_dict({**base, "migration_adapters": [good]}).check() == []
    assert Manifest.from_dict(base).check() == [
        "permissions: migration:adapter needs migration_adapters",
        "capabilities: migration_integration needs migration_adapters",
    ]
    problems = Manifest.from_dict(
        {**base, "permissions": [], "capabilities": [], "migration_adapters": [good, {**good, "key": " navidrome "}]}
    ).check()
    assert problems == [
        "migration_adapters need the migration:adapter permission",
        "migration_adapters need the migration_integration capability",
        "migration_adapters: a key is used twice",
    ]
    bad = Manifest.from_dict(
        {
            **base,
            "migration_adapters": [
                {
                    "key": "Navidrome",
                    "name": " ",
                    "scope": "everyone",
                    "extra": 1,
                    "config_schema": {"Server": {"type": "url", "title": "Server"}},
                    "categories": {
                        "playlists": {"support": "partial"},
                        "mixtapes": {"support": "full", "note": "x"},
                        "history": {"support": "maybe", "incremental": "yes"},
                        "settings": {"support": "full"},
                    },
                    "supported_versions": "x" * 201,
                    "limitations": ["", "x" * 301],
                }
            ],
        }
    ).check()
    assert set(bad) == {
        "migration_adapters[0]: unknown field extra",
        "migration_adapters[0].key: 2-32 lower case letters, digits and _, starting with a letter",
        "migration_adapters[0].name: 1-80 characters",
        "migration_adapters[0].scope: personal (people connect it) or server (administrators connect it)",
        "migration_adapters[0].config_schema.Server: lower case letters, digits and _",
        "migration_adapters[0].config_schema.Server.type: one of string, integer, number, boolean",
        "migration_adapters[0].categories.playlists: a partial or unsupported category needs a reason people can read",
        "migration_adapters[0].categories.mixtapes: unknown migration category",
        "migration_adapters[0].categories.mixtapes: unknown field note",
        "migration_adapters[0].categories.history.support: full, partial or unsupported",
        "migration_adapters[0].categories.history.incremental: true or false",
        "migration_adapters[0].categories.settings: only Sonara bundles carry this category, declare it unsupported",
        "migration_adapters[0].supported_versions: at most 200 characters",
        "migration_adapters[0].limitations[0]: a sentence of at most 300 characters",
        "migration_adapters[0].limitations[1]: a sentence of at most 300 characters",
    }
    assert Manifest.from_dict({**base, "migration_adapters": [{**good, "categories": {}}]}).check() == [
        "migration_adapters[0].categories: an object with at least one migration category"
    ]
    many = [{**good, "key": f"source_{i}", "limitations": ["x"] * 21} for i in range(11)]
    problems = Manifest.from_dict({**base, "migration_adapters": many}).check()
    assert "migration_adapters: at most 10" in problems
    assert "migration_adapters[0].limitations: a list of at most 20 sentences" in problems
    long_id = Manifest.from_dict({**base, "id": "community." + "a" * 150, "migration_adapters": [good]}).check()
    assert long_id == [
        "migration_adapters[0].key: 'module:', the module id, ':' and the key together are at most 160 characters"
    ]
    static = Manifest.from_dict({**base, "runtime": "static", "entrypoint": None, "migration_adapters": [good]})
    assert "migration_adapters: a static module has no service to read sources through" in static.check()


def test_blend_extensions_checked_offline() -> None:
    from sonara_sdk.manifest import Manifest

    base = {"id": "community.example.calm", "name": "Calm", "version": "1.0.0", "entrypoint": "http://calm:8080",
            "minimum_sonara_version": "1.14.0", "permissions": ["blend:extend"]}  # fmt: skip
    good = {"key": "calm_evening", "kind": "strategy", "label": "Calm evening",
            "description": "Rates quiet tracks higher in the evening",
            "fields": {"most": {"type": "number", "title": "Highest energy", "default": 0.5, "minimum": 0,
                                "maximum": 1}}, "timeout_ms": 3000}  # fmt: skip
    profile = {"key": "listening_elsewhere", "kind": "taste_profile", "label": "Listening elsewhere"}
    assert Manifest.from_dict({**base, "blend_extensions": [good, profile]}).check() == []
    assert Manifest.from_dict(base).check() == ["permissions: blend:extend needs blend_extensions"]
    problems = Manifest.from_dict(
        {**base, "permissions": [], "blend_extensions": [good, {**good, "key": " calm_evening "}]}
    ).check()
    assert problems == ["blend_extensions need the blend:extend permission", "blend_extensions: a key is used twice"]
    bad = Manifest.from_dict(
        {
            **base,
            "blend_extensions": [
                {"key": "Calm", "kind": "cards", "label": " ", "description": "x" * 301, "extra": 1,
                 "fields": {"Most": {"type": "float", "title": "Most"}, "token": {"type": "string", "title": "Token",
                                                                                   "secret": True}},
                 "timeout_ms": 20_000},
                {"key": "mine", "kind": "taste_profile", "label": "Mine", "fields": {"x": {"type": "string",
                                                                                          "title": "X"}}},
                {"key": "slow", "kind": "rule", "label": "Slow", "timeout_ms": None, "fields": None},
                {"key": "half", "kind": "voting", "label": "Half", "timeout_ms": 499.5},
            ],
        }
    ).check()  # fmt: skip
    assert set(bad) == {
        "blend_extensions[0]: unknown field extra",
        "blend_extensions[0].key: 2-32 lower case letters, digits and _, starting with a letter",
        "blend_extensions[0].kind: one of compatibility, taste_profile, strategy, rule, voting, statistics, challenge, "
        "artwork",
        "blend_extensions[0].label: 1-60 characters",
        "blend_extensions[0].description: at most 300 characters",
        "blend_extensions[0].fields.Most: lower case letters, digits and _",
        "blend_extensions[0].fields.Most.type: one of string, integer, number, boolean",
        "blend_extensions[0].fields.token: a Blend's settings are never secret (use config_schema)",
        "blend_extensions[0].timeout_ms: 500-10000 milliseconds",
        "blend_extensions[1]: a taste_profile has no fields (people's settings belong in a settings panel)",
        "blend_extensions[2].fields: an object of at most 10 settings",
        "blend_extensions[2].timeout_ms: 500-10000 milliseconds",
        "blend_extensions[3].timeout_ms: 500-10000 milliseconds",
    }
    many = [{**good, "key": f"strategy_{i}", "fields": {f"f{n}": {"type": "number", "title": "F"} for n in range(11)}}
            for i in range(17)]  # fmt: skip
    problems = Manifest.from_dict({**base, "blend_extensions": many}).check()
    assert "blend_extensions: at most 16" in problems
    assert "blend_extensions[0].fields: an object of at most 10 settings" in problems
    assert Manifest.from_dict({**base, "blend_extensions": {"calm": good}}).check() == [
        "blend_extensions: a list of extensions"
    ]
    static = Manifest.from_dict({**base, "runtime": "static", "entrypoint": None, "permissions": ["ui:custom_code"],
                                 "blend_extensions": [good]})  # fmt: skip
    assert "blend_extensions: a static module has no service to ask" in static.check()


def test_insights_extensions_checked_offline() -> None:
    from sonara_sdk.manifest import Manifest

    base = {"id": "community.example.mood", "name": "Mood", "version": "1.0.0", "entrypoint": "http://mood:8080",
            "minimum_sonara_version": "1.15.0",
            "permissions": ["insights:extend", "statistics:read", "library:read"]}  # fmt: skip
    good = {"key": "mood", "kind": "metric", "scope": "personal", "label": "Mood", "description": "From a diary",
            "unit": "score", "combine": "average", "first_days": 90, "inputs": ["listening_days", "top_genres"],
            "fields": {"city": {"type": "string", "title": "City", "max_length": 60}}, "refresh_hours": 12,
            "timeout_ms": 3000}  # fmt: skip
    every = [good, {"key": "tempo", "kind": "dimension", "label": "Tempo class", "multiple": True},
             {"key": "sleep", "kind": "widget", "scope": "personal", "label": "Sleep", "permission": None},
             {"key": "year", "kind": "report", "scope": "server", "permission": "library.manage", "label": "The year",
              "inputs": ["library_totals"]},
             {"key": "bills", "kind": "billing", "label": "Bill"},
             {"key": "sheet", "kind": "export", "label": "Excel", "file": "xlsx", "fields": good["fields"]}]  # fmt: skip
    assert Manifest.from_dict({**base, "insights_extensions": every}).check() == []
    assert Manifest.from_dict(base).check() == ["permissions: insights:extend needs insights_extensions"]
    problems = Manifest.from_dict(
        {**base, "permissions": [], "minimum_sonara_version": "1.14.9",
         "insights_extensions": [good, {**good, "key": " mood "}, every[1], every[3]]}
    ).check()  # fmt: skip
    assert problems == [
        "insights_extensions need the insights:extend permission",
        "insights_extensions need minimum_sonara_version 1.15.0 or later",
        "insights_extensions[0]: needs the statistics:read permission",
        "insights_extensions[1]: needs the statistics:read permission", "insights_extensions: a key is used twice",
        "insights_extensions[2]: needs the library:read permission",
        "insights_extensions[3]: needs the library:read permission",
    ]  # fmt: skip
    bad = Manifest.from_dict(
        {
            **base,
            "insights_extensions": [
                {"key": "Mood", "kind": "number", "label": " ", "description": "x" * 301, "extra": 1, "scope": "mine",
                 "fields": {"City": {"type": "float", "title": "City"}, "token": {"type": "string", "title": "Token",
                                                                                  "secret": True}},
                 "refresh_hours": 0, "timeout_ms": None, "first_days": 3651},
                {"key": "bare", "kind": "metric", "label": "Bare", "permission": "library.manage"},
                {"key": "ours", "kind": "metric", "scope": "server", "label": "Ours", "unit": "date", "combine": "max",
                 "permission": "library.stream", "inputs": ["top_artists", "library_totals", "library_totals"],
                 "fields": {"city": {"type": "string", "title": "City"}}},
                {"key": "mine", "kind": "widget", "scope": "personal", "label": "Mine", "permission": "system.manage",
                 "unit": "count", "first_days": 1, "multiple": False, "file": "csv", "inputs": "top_artists"},
                {"key": "labels", "kind": "dimension", "label": "Labels", "scope": "server", "combine": "sum",
                 "inputs": ["library_totals"], "fields": {"a": {"type": "string", "title": "A"}}, "multiple": "yes"},
                {"key": "sheet", "kind": "export", "label": "Sheet", "file": "exe"},
                "bills",
            ],
        }
    ).check()  # fmt: skip
    where = "insights_extensions"
    assert bad == [
        f"{where}[0]: unknown field extra",
        f"{where}[0].key: 2-32 lower case letters, digits and _, starting with a letter",
        f"{where}[0].kind: one of metric, dimension, report, widget, billing, export",
        f"{where}[0].label: 1-60 characters",
        f"{where}[0].description: at most 300 characters",
        f"{where}[0].scope: personal (asked for each person who turned it on) or server",
        f"{where}[0].fields.City: lower case letters, digits and _",
        f"{where}[0].fields.City.type: one of string, integer, number, boolean",
        f"{where}[0].fields.token: a person's Insights settings are never secret (use a settings panel)",
        f"{where}[0].refresh_hours: 1-720 hours",
        f"{where}[0].timeout_ms: 500-10000 milliseconds",
        f"{where}[0].first_days: 1-3650 days",
        f"{where}[1].scope: a metric names its scope: personal or server",
        f"{where}[1].unit: one of count, ms, percent, ratio, score, days, bytes, bytes_per_second, money, bpm, lufs, hz, "
        "kbps, rating",
        f"{where}[2].fields: means nothing for server metric extensions",
        f"{where}[2].permission: one of system.manage, storage.manage, library.manage, quality.manage, "
        "acquisition.manage, flow.manage",
        f"{where}[2].inputs: unknown top_artists (there are library_totals)",
        f"{where}[2].inputs: something is there twice",
        f"{where}[2].unit: one of count, ms, percent, ratio, score, days, bytes, bytes_per_second, money, bpm, lufs, hz, "
        "kbps, rating",
        f"{where}[2].combine: one of sum, average, last",
        f"{where}[3].unit: means nothing for widget extensions",
        f"{where}[3].first_days: means nothing for widget extensions",
        f"{where}[3].multiple: means nothing for widget extensions",
        f"{where}[3].file: means nothing for widget extensions",
        f"{where}[3].permission: means nothing for personal widget extensions",
        f"{where}[3].inputs: a list of names",
        f"{where}[4].scope: means nothing for dimension extensions",
        f"{where}[4].inputs: means nothing for dimension extensions",
        f"{where}[4].combine: means nothing for dimension extensions",
        f"{where}[4].fields: means nothing for dimension extensions",
        f"{where}[4].multiple: true or false",
        f"{where}[5].file: one of csv, tsv, txt, md, json, jsonl, xml, yaml, ics, pdf, parquet, sqlite, zip, xlsx, ods",
        f"{where}[6]: an object with key, kind and label",
    ]
    many = [{**good, "key": f"mood_{i}", "fields": {f"f{n}": {"type": "number", "title": "F"} for n in range(11)}}
            for i in range(17)]  # fmt: skip
    problems = Manifest.from_dict({**base, "insights_extensions": many}).check()
    assert "insights_extensions: at most 16" in problems
    assert "insights_extensions[0].fields: an object of at most 10 settings" in problems
    assert Manifest.from_dict({**base, "insights_extensions": {"mood": good}}).check() == [
        "insights_extensions: a list of extensions"
    ]
    static = Manifest.from_dict({**base, "runtime": "static", "entrypoint": None, "permissions": ["ui:custom_code"],
                                 "insights_extensions": [good]})  # fmt: skip
    assert "insights_extensions: a static module has no service to ask" in static.check()
