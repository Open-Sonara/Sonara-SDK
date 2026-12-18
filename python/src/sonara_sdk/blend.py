"""Sonara Blend (Sonara Phase 42): what a module adds to Blends, shared playlists made from several people's taste (the
manifest's ``blend_extensions``, permission ``blend:extend``).

    from sonara_sdk import Module

    module = Module("community.example.calm")

    @module.blend_extension("calm_evening", kind="strategy", label="Calm evening",
                            fields={"most": {"type": "number", "title": "Highest energy", "default": 0.5,
                                             "minimum": 0, "maximum": 1}})
    def calm_evening(request):
        most = request["config"]["most"]
        scores = {}
        for recording in request["recordings"]:
            liked = sum(recording["weights"].values()) / max(1, len(recording["weights"]))
            energy = recording["sound"].get("energy", 0.5)
            scores[recording["ref"]] = round(liked * (1.0 if energy <= most else 0.3), 3)
        return {"scores": scores}

    manifest = {..., "minimum_sonara_version": "1.14.0", "permissions": ["blend:extend"],
                "blend_extensions": module.blend_manifest()}

* **Kinds** (:data:`KINDS`, each with its operation): ``compatibility`` (``score``), ``strategy`` (``rank``), ``rule``
  (``filter``), ``voting`` (``decide``), ``statistics`` (``cards``), ``challenge`` (``questions``) and ``artwork``
  (``draw``) are chosen per Blend by whoever may change its rules, with the values of ``fields`` (``request["config"]``);
  a Blend uses at most one of each kind in :data:`ONE_PER_BLEND`. A ``taste_profile`` (``profile``) is different: each
  person turns it on for themselves, its request has only ``version`` and ``kind``, and the person's id comes in the
  ``X-Sonara-User`` header (``request.user_id``). Its settings belong in the module's own settings panel.
* **Calls.** ``POST /sonara/v1/blend/<key>/<operation>``, signed like every request, from Sonara's background jobs only,
  never while someone waits. Sonara waits ``timeout_ms`` (500-10,000, 5,000 by default) and reads at most 300 KB of JSON
  (1 MB for a cover).
* **What is sent** (privacy). Only participants who turned on "Modules" in their Blend choices (off by default) and,
  for some kinds, more (:data:`SWITCHES`): compatibility needs "Compatibility" too, statistics "Statistics", challenges
  "Statistics" and "Attribution", and anonymous participants are never in a challenge. Guests can't turn "Modules" on,
  so they are never sent. Nobody's name, account or role, no titles, no numbers of plays, and not which Blend it is,
  its name or how many people are in it. Tastes are proportions (0 to 1); people, recordings, artists and albums are
  references (``m1``, ``r1``, ``a1``, ``b1``) that mean something in one request only: never store them. Genres are
  names, decades ``"1990"``, languages codes, moods and version types slugs, keys Camelot codes; measured sound is
  rounded (tempo to 5 BPM, loudness to 2 dB, the rest to a tenth) and confidence to a tenth.
* **Answers.** :func:`answer_problems` checks one the way Sonara does. Answers are read strictly (a number in quotes
  isn't a number; fields Sonara doesn't know are ignored), and when anything in one doesn't fit, or the module doesn't
  answer in time or answers with an error, Sonara uses none of it: it does what it does without the extension, and the
  Blend shows that the extension didn't answer. Names of people and titles of recordings an answer points at
  (``member``, ``recording``) are put in by Sonara when somebody looks, as that person may see them.
* **Testing.** :func:`sample_request` builds a request of each kind with made-up references, and
  ``SonaraHarness.blend()`` (:mod:`sonara_sdk.testing`) calls an extension as Sonara does and checks its answer.
"""

from __future__ import annotations

import base64
import binascii
import json
import math
import re
import struct
import unicodedata
import zlib
from collections.abc import Callable, Mapping, Sequence
from html.parser import HTMLParser
from typing import Any, Required, TypedDict, cast

from sonara_sdk.manifest import (
    BLEND_EXTENSION_KEY,
    BLEND_KINDS,
    BLEND_PATH,
    BLEND_PERMISSION,
    BLEND_PERSONAL_KIND,
    BLEND_TIMEOUT_MS,
    CONFIG_KEY,
    MAX_BLEND_EXTENSION_FIELDS,
)

PERMISSION = BLEND_PERMISSION
KINDS = BLEND_KINDS  # kind -> operation
PATH = BLEND_PATH
KEY = BLEND_EXTENSION_KEY
PERSONAL = BLEND_PERSONAL_KIND
TIMEOUT_MS = BLEND_TIMEOUT_MS
VERSION = 1  # "version" in every request; goes up when a call changes in a way modules must know
ONE_PER_BLEND = ("compatibility", "strategy", "voting", "artwork")
# What each request holds: every kind but taste_profile has version, kind, blend ({type, mode}) and config.
REQUEST_FIELDS = ("version", "kind", "blend", "config")
BLEND_FIELDS = ("type", "mode")
KIND_REQUEST_FIELDS: dict[str, tuple[str, ...]] = {
    "compatibility": ("participants",), "taste_profile": (), "strategy": ("participants", "recordings", "length"),
    "rule": ("recordings", "length"), "voting": ("recordings", "voters"), "statistics": ("participants",),
    "challenge": ("participants", "recordings", "count"), "artwork": ("participants", "size", "colors"),
}  # fmt: skip
TASTE_PROFILE_REQUEST_FIELDS = ("version", "kind")
RESPONSE_FIELDS: dict[str, tuple[str, ...]] = {
    "compatibility": ("overall", "categories", "pairs"),
    "taste_profile": ("artists", "genres", "decades", "languages", "moods"),
    "strategy": ("scores",), "rule": ("exclude",), "voting": ("keep",), "statistics": ("cards",),
    "challenge": ("questions",), "artwork": ("png",),
}  # fmt: skip
# The parts of each participant's taste a kind is sent (besides ref and confidence), and how many of each at most.
PARTICIPANT_FIELDS = ("ref", "confidence", "artists", "albums", "genres", "subgenres", "decades", "languages", "moods",
                      "keys", "version_types", "recordings", "sound", "habits")  # fmt: skip
_ALL = ("artists", "albums", "genres", "subgenres", "decades", "languages", "moods", "keys", "version_types")
PARTS: dict[str, tuple[str, ...]] = {
    "compatibility": (*_ALL, "recordings", "sound", "habits"), "strategy": (*_ALL, "sound", "habits"), "rule": (),
    "voting": (), "statistics": (*_ALL, "sound", "habits"), "challenge": (*_ALL, "recordings", "sound"),
    "artwork": ("genres", "subgenres", "decades", "languages", "moods", "sound"),
}  # fmt: skip
TOP = {"artists": 100, "albums": 50, "genres": 30, "subgenres": 50, "decades": 15, "languages": 15, "moods": 30,
       "keys": 24, "version_types": 20, "recordings": 200}  # fmt: skip
SOUND_FIELDS = ("bpm", "energy", "danceability", "loudness")
HABIT_FIELDS = ("completion", "skips", "repeats", "discovery", "diversity")
# The switches a participant needs on for each kind (participants who don't allow it aren't sent at all).
SWITCHES: dict[str, tuple[str, ...]] = {
    "compatibility": ("modules", "compatibility"), "strategy": ("modules",), "rule": ("modules",),
    "voting": ("modules",), "statistics": ("modules", "statistics"), "challenge": ("modules", "attribution", "statistics"),
    "artwork": ("modules",),
}  # fmt: skip
RECORDING_FIELDS = ("ref", "artist", "genres", "decade", "language", "version_type", "in_library", "sound", "weights")
VOTED_RECORDING_FIELDS = ("ref", "counts")
MAX_RECORDINGS = 500
VOTES = ("like", "love", "dislike", "skip", "more", "less", "veto", "approve", "reject")
COMPATIBILITY_CATEGORIES = ("artists", "tracks", "genres", "subgenres", "eras", "sound", "languages", "habits",
                            "recordings", "discovery")  # fmt: skip
PAIR_FIELDS = ("members", "overall", "categories")
CARD_FIELDS = ("label", "value", "detail", "member")
QUESTION_FIELDS = ("prompt", "options", "correct", "explanation")
OPTION_FIELDS = ("text", "member", "recording")  # exactly one of them
KNOWN_FIELDS = ("id", "musicbrainz_id", "name", "weight")  # a taste_profile's artists and genres
MAX_CARDS, MAX_QUESTIONS, MAX_OPTIONS = 12, 20, 6
MAX_PAIRS, MAX_CATEGORIES = 5000, 50
MAX_PROFILE_ITEMS = {"artists": 500, "genres": 100, "decades": 30, "languages": 60, "moods": 100}
MAX_JSON_RESPONSE, MAX_ARTWORK_RESPONSE = 300_000, 1_000_000
IMAGE_SIZES = (256, 2048)  # a cover is a square PNG of this many pixels; Sonara asks for 1000
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
DECADE = re.compile(r"^(1[89]|20)\d0$")
REF_MAX = 16
TEXT_LIMITS = {"label": 200, "detail": 1000, "prompt": 500, "option": 200, "explanation": 1000, "id": 64, "name": 500}
WEIGHT_MAX = 1_000_000
# The types and modes Blends have in Sonara 1.14.0 (request["blend"]); answer for others too, as more may come.
BLEND_TYPES = ("duo", "group", "family", "party", "discovery", "throwback", "genre", "temporary", "custom")
BLEND_MODES = ("maximum_compatibility", "balanced", "discovery", "comfort", "equal_representation", "experimental",
               "nostalgia", "custom")  # fmt: skip

# --- what is sent -----------------------------------------------------------------------------------------------------


class BlendInfo(TypedDict):
    type: str  # BLEND_TYPES
    mode: str  # BLEND_MODES


class Sound(TypedDict, total=False):
    bpm: float  # to 5 BPM
    energy: float  # 0 to 1, to a tenth
    danceability: float
    loudness: float  # dB, to 2


class Habits(TypedDict, total=False):
    completion: float  # 0 to 1, to a tenth
    skips: float
    repeats: float
    discovery: float
    diversity: float


class Participant(TypedDict, total=False):
    """One participant's taste: shares from 0 to 1 by reference, name or code, the strongest first (:data:`TOP`)."""

    ref: Required[str]  # m1, m2…
    confidence: Required[float]  # 0 to 1, to a tenth: how much Sonara knows about their taste
    artists: dict[str, float]  # a1…
    albums: dict[str, float]  # b1…
    genres: dict[str, float]  # names
    subgenres: dict[str, float]
    decades: dict[str, float]  # "1990"
    languages: dict[str, float]  # codes
    moods: dict[str, float]  # slugs
    keys: dict[str, float]  # Camelot codes ("8A")
    version_types: dict[str, float]  # slugs (original, remix, live…)
    recordings: dict[str, float]  # r1…: how much they like each, 0 to 1 (compatibility and challenge)
    sound: Sound
    habits: Habits


class Recording(TypedDict):
    """A recording a playlist may be chosen from (strategy, rule) or a question may be about (challenge)."""

    ref: str  # r1…
    artist: str | None  # a1…
    genres: list[str]  # names
    decade: int | None  # 1990
    language: str | None
    version_type: str | None
    in_library: bool
    sound: Sound
    weights: dict[str, float]  # m1…: how much each participant is expected to like it, 0 to 1


class VotedRecording(TypedDict):
    ref: str  # r1…
    counts: dict[str, int]  # VOTES: how many participants who allow extensions said so (only those above 0)


class TasteProfileRequest(TypedDict):
    version: int
    kind: str


class _Request(TypedDict):
    version: int
    kind: str
    blend: BlendInfo
    config: dict[str, Any]  # the extension's fields as the Blend's owner set them, defaults included


class CompatibilityRequest(_Request):
    participants: list[Participant]  # two or more


class StrategyRequest(_Request):
    participants: list[Participant]
    recordings: list[Recording]  # at most 500, the best ones
    length: int  # tracks the playlist will have


class RuleRequest(_Request):
    recordings: list[Recording]
    length: int


class VotingRequest(_Request):
    recordings: list[VotedRecording]  # at most 500, the ones voted on last first
    voters: int  # how many participants who allow extensions may vote


class StatisticsRequest(_Request):
    participants: list[Participant]


class ChallengeRequest(_Request):
    participants: list[Participant]
    recordings: list[Recording]
    count: int  # questions wanted, 1 to 20


class ArtworkRequest(_Request):
    participants: list[Participant]
    size: int  # pixels, 256 to 2048
    colors: list[str]  # up to 12 "#rrggbb" Sonara would use (may be empty)


# --- what may come back ---------------------------------------------------------------------------------------------


class Pair(TypedDict, total=False):
    members: Required[list[str]]  # two participants (m1, m2)
    overall: float | None  # 0 to 100; None: not enough to say
    categories: dict[str, float | None]  # COMPATIBILITY_CATEGORIES


class CompatibilityAnswer(TypedDict, total=False):
    overall: Required[float | None]
    categories: dict[str, float | None]
    pairs: list[Pair]


class StrategyAnswer(TypedDict):
    scores: dict[str, float]  # recording ref: 0 to 1; one left out counts as 0


class RuleAnswer(TypedDict):
    exclude: list[str]  # recording refs that may not be in the playlist


class VotingAnswer(TypedDict):
    keep: dict[str, bool]  # recording ref: stays or goes; one left out follows the Blend's own rule


class Card(TypedDict, total=False):
    label: Required[str]  # plain text, shown up to 60 characters
    value: Required[str | int | float]  # shown up to 80 characters
    detail: str | None  # shown up to 200 characters
    member: str | None  # a card about one participant (m1)


class StatisticsAnswer(TypedDict):
    cards: list[Card]  # at most 12


class Option(TypedDict, total=False):
    text: str  # exactly one of these
    member: str
    recording: str


class Question(TypedDict, total=False):
    prompt: Required[str]
    options: Required[list[Option]]  # 2 to 6, all different
    correct: Required[int]  # the right option's index
    explanation: str | None


class ChallengeAnswer(TypedDict):
    questions: list[Question]  # at most 20


class ArtworkAnswer(TypedDict):
    png: str  # base64 of a square PNG of 256 to 2048 pixels; Sonara draws it again and keeps the pixels only


class KnownItem(TypedDict, total=False):
    """An artist or genre a taste_profile names: by its id in Sonara, its MusicBrainz id or its name (what this server
    doesn't have is left out; a name several artists have stands for none of them)."""

    id: str | None
    musicbrainz_id: str | None
    name: str | None
    weight: Required[float]  # 0 to 1,000,000; Sonara turns weights into shares


class TasteProfileAnswer(TypedDict, total=False):
    artists: list[KnownItem]
    genres: list[KnownItem]
    decades: dict[str, float]  # "1990": weight
    languages: dict[str, float]  # language codes or names
    moods: dict[str, float]  # mood names or slugs


class BlendRequest(dict[str, Any]):
    """One call from Sonara: the request body as a dict (``request["config"]``, ``request["participants"]``…), with
    the extension's ``key`` and ``kind``, ``user_id`` (the person a ``taste_profile`` is asked about, from
    ``X-Sonara-User``; None for the other kinds) and the request's ``headers``."""

    def __init__(self, body: Mapping[str, Any], *, key: str, kind: str, user_id: str | None = None,
                 headers: Mapping[str, str] | None = None) -> None:  # fmt: skip
        super().__init__(body)
        self.key = key
        self.kind = kind
        self.user_id = user_id
        self.headers = dict(headers or {})

    @property
    def config(self) -> dict[str, Any]:
        value = self.get("config")
        return value if isinstance(value, dict) else {}

    @property
    def participants(self) -> list[Participant]:
        value = self.get("participants")
        return value if isinstance(value, list) else []

    @property
    def recordings(self) -> list[Any]:
        value = self.get("recordings")
        return value if isinstance(value, list) else []


Handler = Callable[[BlendRequest], Any]


def extension_spec(key: str, *, kind: str, label: str, description: str | None = None,
                   fields: Mapping[str, Mapping[str, Any]] | None = None,
                   timeout_ms: int | None = None) -> dict[str, Any]:  # fmt: skip
    """The manifest entry of one extension (``blend_extensions``). Raises ValueError for a key, kind or fields Sonara
    would never take; :meth:`~sonara_sdk.manifest.Manifest.check` checks the rest."""
    if not KEY.fullmatch(key):
        raise ValueError(f"Blend extension key {key!r}: 2-32 lower case letters, digits and _, starting with a letter")
    if kind not in KINDS:
        raise ValueError(f"Blend extension {key!r}: kind is one of {', '.join(KINDS)}")
    if kind == PERSONAL and fields:
        raise ValueError(f"Blend extension {key!r}: a taste_profile has no fields (use a settings panel)")
    if fields and (len(fields) > MAX_BLEND_EXTENSION_FIELDS or not all(CONFIG_KEY.fullmatch(f) for f in fields)):
        raise ValueError(f"Blend extension {key!r}: at most {MAX_BLEND_EXTENSION_FIELDS} fields named in lower case")
    spec: dict[str, Any] = {"key": key, "kind": kind, "label": label}
    if description is not None:
        spec["description"] = description
    if fields:
        spec["fields"] = {name: dict(field) for name, field in fields.items()}
    if timeout_ms is not None:
        spec["timeout_ms"] = timeout_ms
    return spec


def png_answer(png: bytes) -> ArtworkAnswer:
    """An ``artwork`` answer from a PNG's bytes (a handler may also return the bytes themselves)."""
    return {"png": base64.b64encode(png).decode("ascii")}


def png_size(data: bytes) -> tuple[int, int] | None:
    """A PNG's width and height from its header, or None when it isn't a PNG. Sonara also decodes the whole picture."""
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[8:16] != b"\x00\x00\x00\x0dIHDR":
        return None
    if zlib.crc32(data[12:29]) != struct.unpack(">I", data[29:33])[0]:
        return None
    width, height = struct.unpack(">II", data[16:24])
    return int(width), int(height)


# --- made-up requests for tests -------------------------------------------------------------------------------------

_GENRES = ("Rock", "Pop", "Electronic", "Jazz", "Hip hop", "Folk", "Soul", "Classical")
_SUBGENRES = ("Indie rock", "Synth-pop", "House", "Bebop", "Trap", "Chamber folk", "Neo soul", "Baroque")
_LANGUAGES = ("en", "es", "fr", "ja", "de")
_MOODS = ("calm", "energetic", "happy", "melancholic", "romantic")
_KEYS = ("8A", "8B", "5A", "11B", "2A", "9B")
_VERSION_TYPES = ("original", "remix", "live", "acoustic")
_DECADES = ("1970", "1980", "1990", "2000", "2010", "2020")


def _shares(names: Sequence[str], person: int, top: int) -> dict[str, float]:
    """Made-up shares that add up to about 1, different for each person."""
    picked = [names[(person + i) % len(names)] for i in range(min(len(names), top, 4))]
    raw = [len(picked) - i for i in range(len(picked))]
    return {name: round(value / sum(raw), 3) for name, value in zip(picked, raw, strict=True)}


def _participant(kind: str, person: int, recordings: int, artists: int, albums: int) -> Participant:
    out: dict[str, Any] = {"ref": f"m{person}", "confidence": round(min(1.0, 0.4 + 0.2 * person), 1)}
    made_up: dict[str, Sequence[str]] = {
        "artists": [f"a{i}" for i in range(1, artists + 1)], "albums": [f"b{i}" for i in range(1, albums + 1)],
        "genres": _GENRES, "subgenres": _SUBGENRES, "decades": _DECADES, "languages": _LANGUAGES, "moods": _MOODS,
        "keys": _KEYS, "version_types": _VERSION_TYPES,
    }  # fmt: skip
    for part in PARTS[kind]:
        if part in made_up:
            out[part] = _shares(made_up[part], person, TOP[part])
        elif part == "recordings":  # some of the request's recordings, and two that are only liked
            out[part] = {f"r{i}": round(1 - ((i + person) % 5) / 5, 3) for i in range(1, recordings + 3)
                         if (i + person) % 5 != 0}  # fmt: skip
        elif part == "sound":
            out[part] = {"bpm": 100.0 + 5 * person, "energy": round(0.3 + 0.1 * person, 1), "danceability": 0.6,
                         "loudness": -8.0}  # fmt: skip
        elif part == "habits":
            out[part] = {"completion": 0.8, "skips": 0.2, "repeats": 0.3, "discovery": round(0.1 * person, 1),
                         "diversity": 0.6}  # fmt: skip
    return cast(Participant, out)


def _recording(n: int, people: int) -> Recording:
    return {
        "ref": f"r{n}", "artist": f"a{(n - 1) % 4 + 1}", "genres": [_GENRES[n % len(_GENRES)]],
        "decade": int(_DECADES[n % len(_DECADES)]), "language": _LANGUAGES[n % len(_LANGUAGES)],
        "version_type": _VERSION_TYPES[n % len(_VERSION_TYPES)], "in_library": n % 3 != 0,
        "sound": {"bpm": 90.0 + 5 * (n % 8), "energy": round((n % 10) / 10, 1), "danceability": 0.5, "loudness": -10.0},
        "weights": {f"m{p}": round(((n + p) % 7) / 7, 3) for p in range(1, people + 1)},
    }  # fmt: skip


def sample_request(kind: str, *, config: Mapping[str, Any] | None = None, participants: int = 3,
                   recordings: int = 8, blend_type: str = "group", mode: str = "balanced", length: int = 50,
                   count: int = 5, size: int = 1000,
                   colors: Sequence[str] = ("#1d4ed8", "#f59e0b", "#10b981")) -> dict[str, Any]:  # fmt: skip
    """A request of ``kind`` as Sonara sends it, with made-up references (``m1``…, ``r1``…, ``a1``…, ``b1``…), for
    tests. ``config`` is the extension's settings as the Blend's owner chose them (``SonaraHarness.blend`` fills in the
    fields' defaults)."""
    if kind not in KINDS:
        raise ValueError(f"unknown kind of Blend extension {kind!r} (one of {', '.join(KINDS)})")
    if kind == PERSONAL:
        return {"version": VERSION, "kind": kind}
    if participants < (2 if kind == "compatibility" else 1):
        raise ValueError("Sonara asks about one participant at least (compatibility: two)")
    if not 1 <= recordings <= MAX_RECORDINGS:
        raise ValueError(f"1 to {MAX_RECORDINGS} recordings")
    request: dict[str, Any] = {"version": VERSION, "kind": kind, "blend": {"type": blend_type, "mode": mode},
                               "config": dict(config or {})}  # fmt: skip
    if PARTS[kind]:
        request["participants"] = [_participant(kind, p, recordings, 6, 4) for p in range(1, participants + 1)]
    if kind in ("strategy", "rule", "challenge"):
        request["recordings"] = [_recording(n, participants) for n in range(1, recordings + 1)]
    if kind in ("strategy", "rule"):
        request["length"] = length
    elif kind == "challenge":
        request["count"] = min(MAX_QUESTIONS, max(1, count))
    elif kind == "voting":
        voted = []
        for n in range(1, recordings + 1):
            counts = {VOTES[(n + i) % 4]: (n + i) % participants + 1 for i in range(2)}
            voted.append({"ref": f"r{n}", "counts": counts})
        request["recordings"], request["voters"] = voted, participants
    elif kind == "artwork":
        low, high = IMAGE_SIZES
        request["size"] = min(high, max(low, size))
        request["colors"] = [c for c in colors if COLOR.fullmatch(c)][:12]
    return request


# --- checking an answer the way Sonara does -------------------------------------------------------------------------

_SPACE = re.compile(r"\s+")
# zero-width characters, bidirectional embeddings, overrides and isolates, and the BOM: Sonara removes them
_INVISIBLE = re.compile("[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]")
_HIDDEN = frozenset({"script", "style", "template", "noscript", "iframe", "object", "embed", "svg", "math", "head",
                     "title", "textarea", "select"})  # fmt: skip
_BLOCKS = frozenset({"br", "p", "div", "li", "ul", "ol", "tr", "td", "th", "table", "h1", "h2", "h3", "h4", "h5", "h6",
                     "blockquote", "pre", "section", "article", "header", "footer", "hr", "dd", "dt"})  # fmt: skip


class _Words(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.words: list[str] = []
        self.hidden = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _HIDDEN:
            self.hidden += 1
        elif tag in _BLOCKS:
            self.words.append(" ")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _BLOCKS:
            self.words.append(" ")

    def handle_endtag(self, tag: str) -> None:
        if tag in _HIDDEN:
            self.hidden = max(0, self.hidden - 1)
        elif tag in _BLOCKS:
            self.words.append(" ")

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.words.append(data)


def _plain(value: str, limit: int) -> str:
    """What Sonara shows of a module's text: markup dropped (with what scripts and styles hold), character references
    decoded, invisible and control characters gone, on one line, cut at ``limit`` characters."""
    parser = _Words()
    try:
        parser.feed(value)
        parser.close()
        text = "".join(parser.words)
    except Exception:  # markup the parser gives up on: no tags at all
        text = re.sub(r"<[^>]*>", " ", value)
    text = "".join(c if c in "\t\n\r " or unicodedata.category(c) not in ("Cc", "Cf", "Cs", "Co") else " "
                   for c in _INVISIBLE.sub("", text))  # fmt: skip
    text = _SPACE.sub(" ", text).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


class _Checker:
    def __init__(self, request: Mapping[str, Any]) -> None:
        self.problems: list[str] = []
        participants = request.get("participants") or []
        self.people = {p.get("ref") for p in participants if isinstance(p, Mapping)}
        recordings: set[Any] = {r.get("ref") for r in request.get("recordings") or [] if isinstance(r, Mapping)}
        for person in participants:
            if isinstance(person, Mapping) and isinstance(person.get("recordings"), Mapping):
                recordings.update(person["recordings"])
        self.recordings = recordings

    def add(self, where: str, problem: str) -> None:
        self.problems.append(f"{where}: {problem}")

    def ref(self, value: Any, where: str) -> bool:
        if not isinstance(value, str) or len(value) > REF_MAX:
            self.add(where, f"a reference of at most {REF_MAX} characters")
            return False
        return True

    def person(self, value: Any, where: str) -> None:
        if self.ref(value, where) and value not in self.people:
            self.add(where, "not a participant of this request")

    def recording(self, value: Any, where: str) -> None:
        if self.ref(value, where) and value not in self.recordings:
            self.add(where, "not a recording of this request")

    def text(self, value: Any, where: str, limit: int, *, shown: int, optional: bool = False) -> None:
        if value is None and optional:
            return
        if not isinstance(value, str) or not (0 if optional else 1) <= len(value) <= limit:
            self.add(where, f"text of {'at most' if optional else '1 to'} {limit} characters")
        elif not optional and not _plain(value, shown):
            self.add(where, "needs text")

    def score(self, value: Any, where: str, highest: float) -> None:
        if value is not None and not (_number(value) and 0 <= value <= highest):
            self.add(where, f"a number from 0 to {highest:g}, or null")

    def items(self, answer: Mapping[str, Any], name: str, kind: type[Any], most: int, *, required: bool = True,
              least: int = 0) -> Any:  # fmt: skip
        """``answer[name]`` when it is a list or an object (``kind``) of ``least`` to ``most`` entries, else None.
        Missing and not ``required``: empty (an explicit null isn't)."""
        if name not in answer and not required:
            return kind()
        value = answer.get(name)
        noun = "a list" if kind is list else "an object"
        if not isinstance(value, kind):
            self.add(name, f"required: {noun}" if name not in answer else f"must be {noun}")
            return None
        if not least <= len(value) <= most:
            self.add(name, f"{noun} of {least} to {most} entries")
            return None
        return value

    def categories(self, value: Any, where: str) -> None:
        if not isinstance(value, dict) or len(value) > MAX_CATEGORIES:
            self.add(where, f"an object of at most {MAX_CATEGORIES} categories")
            return
        for code, score in value.items():
            if code not in COMPATIBILITY_CATEGORIES:
                self.add(where, f"unknown category {code!r}")
            self.score(score, f"{where}.{code}", 100)


def _compatibility(check: _Checker, answer: Mapping[str, Any]) -> None:
    if "overall" not in answer:
        check.add("overall", "required (a number from 0 to 100, or null)")
    check.score(answer.get("overall"), "overall", 100)
    if "categories" in answer:
        check.categories(answer["categories"], "categories")
    seen: list[frozenset[str]] = []
    for n, pair in enumerate(check.items(answer, "pairs", list, MAX_PAIRS, required=False) or ()):
        where = f"pairs.{n}"
        if not isinstance(pair, dict):
            check.add(where, "an object with members")
            continue
        members = pair.get("members")
        if not isinstance(members, list) or len(members) != 2:
            check.add(f"{where}.members", "a list of two participants")
        else:
            for i, member in enumerate(members):
                check.person(member, f"{where}.members.{i}")
            if all(isinstance(m, str) for m in members):
                both = frozenset(members)
                if len(both) != 2 or both in seen:
                    check.add(where, "the same people twice")
                seen.append(both)
        check.score(pair.get("overall"), f"{where}.overall", 100)
        if "categories" in pair:
            check.categories(pair["categories"], f"{where}.categories")


def _strategy(check: _Checker, answer: Mapping[str, Any]) -> None:
    for ref, score in (check.items(answer, "scores", dict, MAX_RECORDINGS, least=1) or {}).items():
        check.recording(ref, "scores")
        if not (_number(score) and 0 <= score <= 1):
            check.add(f"scores.{ref}", "a number from 0 to 1")


def _rule(check: _Checker, answer: Mapping[str, Any]) -> None:
    for n, ref in enumerate(check.items(answer, "exclude", list, MAX_RECORDINGS) or ()):
        check.recording(ref, f"exclude.{n}")


def _voting(check: _Checker, answer: Mapping[str, Any]) -> None:
    for ref, keep in (check.items(answer, "keep", dict, MAX_RECORDINGS) or {}).items():
        check.recording(ref, "keep")
        if not isinstance(keep, bool):
            check.add(f"keep.{ref}", "true or false")


def _statistics(check: _Checker, answer: Mapping[str, Any]) -> None:
    for n, card in enumerate(check.items(answer, "cards", list, MAX_CARDS) or ()):
        where = f"cards.{n}"
        if not isinstance(card, dict):
            check.add(where, "an object with label and value")
            continue
        check.text(card.get("label"), f"{where}.label", TEXT_LIMITS["label"], shown=60)
        value = card.get("value")
        if isinstance(value, str):
            if not _plain(value, 80):
                check.add(f"{where}.value", "needs text")
        elif not _number(value):
            check.add(f"{where}.value", "text or a number")
        check.text(card.get("detail"), f"{where}.detail", TEXT_LIMITS["detail"], shown=200, optional=True)
        member = card.get("member")
        if member is not None and check.ref(member, f"{where}.member") and member and member not in check.people:
            check.add(f"{where}.member", "not a participant of this request")  # "" is about nobody, like null


def _challenge(check: _Checker, answer: Mapping[str, Any]) -> None:
    for n, question in enumerate(check.items(answer, "questions", list, MAX_QUESTIONS) or ()):
        where = f"questions.{n}"
        if not isinstance(question, dict):
            check.add(where, "an object with prompt, options and correct")
            continue
        check.text(question.get("prompt"), f"{where}.prompt", TEXT_LIMITS["prompt"], shown=200)
        options = question.get("options")
        given: list[tuple[str, Any]] = []
        if not isinstance(options, list) or not 2 <= len(options) <= MAX_OPTIONS:
            check.add(f"{where}.options", f"a list of 2 to {MAX_OPTIONS} options")
            options = []
        for i, option in enumerate(options):
            at = f"{where}.options.{i}"
            if not isinstance(option, dict):
                check.add(at, "an object with text, member or recording")
                continue
            set_ = [name for name in OPTION_FIELDS if option.get(name) is not None]
            if len(set_) != 1:
                check.add(at, "one of text, member and recording")
                continue
            name, value = set_[0], option[set_[0]]
            if name == "member":
                check.person(value, at)
            elif name == "recording":
                check.recording(value, at)
            else:
                check.text(value, at, TEXT_LIMITS["option"], shown=120)
                value = _plain(value, 120) if isinstance(value, str) else value
            given.append((name, json.dumps(value, sort_keys=True, default=str)))
        if len(set(given)) != len(given):
            check.add(where, "an option is there twice")
        correct = question.get("correct")
        if not isinstance(correct, int) or isinstance(correct, bool) or not 0 <= correct < MAX_OPTIONS:
            check.add(f"{where}.correct", f"the index of the right option (a whole number from 0 to {MAX_OPTIONS - 1})")
        elif options and correct >= len(options):
            check.add(f"{where}.correct", "no such option")
        check.text(question.get("explanation"), f"{where}.explanation", TEXT_LIMITS["explanation"], shown=300,
                   optional=True)  # fmt: skip


def _artwork(check: _Checker, answer: Mapping[str, Any]) -> None:
    png = answer.get("png")
    if not isinstance(png, str) or not png:
        check.add("png", "base64 of a PNG is required")
        return
    try:
        data = base64.b64decode(png, validate=True)
    except (binascii.Error, ValueError):
        check.add("png", "not a picture Sonara can read")
        return
    size = png_size(data)
    if size is None:
        check.add("png", "not a PNG")
        return
    low, high = IMAGE_SIZES
    if size[0] != size[1] or not low <= size[0] <= high:
        check.add("png", f"a square of {low} to {high} pixels")


def _taste_profile(check: _Checker, answer: Mapping[str, Any]) -> None:
    for name in ("artists", "genres"):
        for n, item in enumerate(check.items(answer, name, list, MAX_PROFILE_ITEMS[name], required=False) or ()):
            where = f"{name}.{n}"
            if not isinstance(item, dict):
                check.add(where, "an object with weight and id, musicbrainz_id or name")
                continue
            for field, limit in (("id", 64), ("musicbrainz_id", 64), ("name", 500)):
                check.text(item.get(field), f"{where}.{field}", limit, shown=limit, optional=True)
            weight: Any = item.get("weight")
            if not (_number(weight) and 0 <= weight <= WEIGHT_MAX):
                check.add(f"{where}.weight", f"required: a number from 0 to {WEIGHT_MAX:,}")
    for name in ("decades", "languages", "moods"):
        for value, weight in (check.items(answer, name, dict, MAX_PROFILE_ITEMS[name], required=False) or {}).items():
            if name == "decades" and not DECADE.fullmatch(value):
                check.add("decades", "years like 1990")
            if not (_number(weight) and 0 <= weight <= WEIGHT_MAX):
                check.add(f"{name}.{value}", f"a number from 0 to {WEIGHT_MAX:,}")


_CHECKS: dict[str, Callable[[_Checker, Mapping[str, Any]], None]] = {
    "compatibility": _compatibility, "taste_profile": _taste_profile, "strategy": _strategy, "rule": _rule,
    "voting": _voting, "statistics": _statistics, "challenge": _challenge, "artwork": _artwork,
}  # fmt: skip


def answer_problems(request: Mapping[str, Any], answer: Any) -> list[str]:
    """What Sonara would refuse in ``answer`` to ``request`` (empty: it would use it): its shape, sizes and ranges, and
    that every reference is one of the request's. One problem is enough for Sonara to drop the whole answer."""
    kind = request.get("kind")
    if kind not in _CHECKS:
        return [f"kind: unknown kind of Blend extension {kind!r}"]
    if not isinstance(answer, dict):
        return ["the answer is not a JSON object"]
    try:
        size = len(json.dumps(answer, allow_nan=False).encode())
    except (TypeError, ValueError):
        return ["the answer isn't plain JSON (finite numbers, text, true, false, null, lists and objects only)"]
    most = MAX_ARTWORK_RESPONSE if kind == "artwork" else MAX_JSON_RESPONSE
    check = _Checker(request)
    if size > most:
        check.problems.append(f"the answer is larger than {most:,} bytes")
    _CHECKS[kind](check, answer)
    return check.problems
