"""Recording versions (Sonara Phase 33): version types a module adds and suggests for tracks (``versions:write``).

    manifest = {..., "permissions": ["versions:write"],
                "version_types": [{"slug": "music_box", "name": "Music box", "category": "arrangement",
                                   "keywords": ["music box", "musicbox"]}]}

    client.set_version_types(track_id, [{"slug": "music_box", "confidence": 0.9, "evidence": "Music box timbre"}])
    client.clear_version_types(track_id)      # withdraw everything the module said about the track

* **Types.** The manifest's ``version_types`` (up to 20) add types next to Sonara's own: ``slug`` (2-32 lower-case
  letters, digits and ``_``, starting with a letter), ``name``, ``description``, ``category``, ``same_performance``
  and ``keywords``. Keywords are plain words or phrases that detection finds as whole words in a title's decorations
  ("Song (Music Box)"); never patterns. A slug Sonara already has (built-in, an administrator's or another module's)
  isn't taken over: the module's type is skipped and the module log says so.
* **Lifecycle.** The types are active while the module is enabled, granted ``versions:write`` and declaring them.
  Switched off, the permission revoked, a type no longer declared or the module removed without its data: the type
  stays with its assignments but is inactive (not offered, browsed, detected or assignable).
* **Suggestions.** ``PUT /api/v1/tracks/{track_id}/version-types/module`` with ``{types: [{slug, confidence,
  evidence?}]}`` (up to 10, any active type, Sonara's own included) replaces what the module said about the track
  before; ``DELETE`` withdraws it. Each is kept as the module's source on the assignment: confirmed from the
  ``type_auto_confirm`` setting (0.8 by default), a suggestion below it. A person's decision always wins.
"""

from __future__ import annotations

import re
from typing import Any

PERMISSION = "versions:write"
SLUG = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
CATEGORIES = ("edit", "performance", "arrangement", "derivative", "release", "other")
KEYS = ("slug", "name", "description", "category", "same_performance", "keywords")
MAX_TYPES, MAX_KEYWORDS = 20, 20
NAME_MAX, DESCRIPTION_MAX = 60, 300
# A keyword: letters, digits, spaces and ' & + . -, starting and ending with a letter or digit, 1-60 characters.
KEYWORD = re.compile(r"^[^\W_](?:[\w '&+.-]{0,58}[^\W_])?$")
KEYWORD_MAX = 60
# Why a module's type is inactive (kept with its assignments, but not offered, browsed, detected or assignable).
INACTIVE_WHEN = ("disabled", "permission_revoked", "not_declared", "removed")
# Suggesting version types for a track (PUT replaces the module's word, DELETE withdraws it).
ASSIGN_PATH = "/api/v1/tracks/{track_id}/version-types/module"
ASSIGN_METHODS = ("PUT", "DELETE")
ASSIGN_FIELDS = ("types",)
TYPE_FIELDS = ("slug", "confidence", "evidence")
MAX_ASSIGNED, EVIDENCE_MAX, ASSIGN_SLUG_MAX = 10, 300, 32
AUTO_CONFIRM = 0.8  # the type_auto_confirm setting's default: from it a module's word confirms a type


def clean_keywords(values: Any) -> tuple[list[str], list[str]]:
    """A type's keywords as Sonara keeps them (spaces collapsed, empty ones and case-insensitive duplicates dropped),
    and the problems with them."""
    if not isinstance(values, list):
        return [], [f"a list of at most {MAX_KEYWORDS} words or phrases"]
    problems = [f"at most {MAX_KEYWORDS} keywords"] if len(values) > MAX_KEYWORDS else []
    out: list[str] = []
    for value in values:
        if not isinstance(value, str):
            problems.append(f"{value!r}: a word or phrase (text)")
            continue
        text = " ".join(value.split())
        if not text:
            continue
        if not KEYWORD.fullmatch(text):
            problems.append(f"“{text[:KEYWORD_MAX]}”: use letters, numbers, spaces and ' & + . - (up to {KEYWORD_MAX} "
                            "characters)")  # fmt: skip
        elif text.casefold() not in {k.casefold() for k in out}:
            out.append(text)
    return out, problems


def check(version_types: Any, permissions: list[str], runtime: str = "container") -> list[str]:
    """Problems Sonara would refuse in a manifest's ``version_types`` (empty when it looks fine)."""
    if version_types is None:
        return []
    if not isinstance(version_types, list):
        return ["version_types: a list of version types"]
    if not version_types:
        return []
    problems: list[str] = []
    if runtime == "static":
        problems.append(f"version_types: a static module can't add version types (it can't ask for {PERMISSION})")
    elif PERMISSION not in permissions:
        problems.append(f"version_types need the {PERMISSION} permission")
    if len(version_types) > MAX_TYPES:
        problems.append(f"version_types: at most {MAX_TYPES}")
    slugs = [t["slug"].strip() for t in version_types if isinstance(t, dict) and isinstance(t.get("slug"), str)]
    if len(set(slugs)) != len(slugs):
        problems.append("version_types: a slug is used twice")
    for n, spec in enumerate(version_types):
        where = f"version_types.{n}"
        if not isinstance(spec, dict):
            problems.append(f"{where}: an object with slug and name")
            continue
        problems += _type_problems(where, spec)
    return problems


def _type_problems(where: str, spec: dict[str, Any]) -> list[str]:
    problems = [f"{where}: unknown key {k}" for k in spec if k not in KEYS]
    slug = spec.get("slug")
    if not isinstance(slug, str) or not SLUG.fullmatch(slug.strip()):
        problems.append(f"{where}.slug: 2-32 lower-case letters, digits and _, starting with a letter")
    name = spec.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= NAME_MAX:
        problems.append(f"{where}.name: 1-{NAME_MAX} characters")
    description = spec.get("description")
    if description is not None and (not isinstance(description, str) or len(description.strip()) > DESCRIPTION_MAX):
        problems.append(f"{where}.description: at most {DESCRIPTION_MAX} characters")
    if spec.get("category", "other") not in CATEGORIES:
        problems.append(f"{where}.category: one of {', '.join(CATEGORIES)}")
    if not isinstance(spec.get("same_performance", False), bool):
        problems.append(f"{where}.same_performance: true or false")
    _, keyword_problems = clean_keywords(spec.get("keywords", []))
    problems += [f"{where}.keywords: {p}" for p in keyword_problems]
    return problems
