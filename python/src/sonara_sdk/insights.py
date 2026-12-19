"""Sonara Insights (Sonara Phase 43): what a module adds to Insights, Sonara's statistics, dashboards, reports and files
(the manifest's ``insights_extensions``, permission ``insights:extend``).

    from sonara_sdk import Module

    module = Module("community.example.mood")

    @module.insights_extension("mood", kind="metric", scope="personal", label="Mood", unit="score", combine="average",
                               inputs=["listening_days"],
                               fields={"usual": {"type": "integer", "title": "Minutes on a usual day", "default": 60,
                                                 "minimum": 1}})
    def mood(request):
        usual = request["config"]["usual"]
        values = []
        for day in request["inputs"].get("listening_days", []):  # not there when the person keeps it to themselves
            minutes = day["listened_ms"] / 60_000
            values.append({"day": day["day"], "value": round(min(100, 100 * minutes / usual))})
        return {"values": values}

    manifest = {..., "minimum_sonara_version": "1.15.0", "permissions": ["insights:extend", "statistics:read"],
                "insights_extensions": module.insights_manifest()}

* **Kinds** (:data:`KINDS`, each with its operation): a ``metric`` (``values``) is a number per day, shown like Sonara's own;
  a ``dimension`` (``labels``) sorts the library's recordings into up to 50 groups; a ``widget`` (``content``) is a part of a
  dashboard or report and a ``report`` (``document``) a longer part of a report, both made of blocks and charts
  (:func:`chart`); ``billing`` (``charges``) is what storage providers charged, shown beside Sonara's own estimates and never
  added to them; an ``export`` (``file``) is a format for the files people make.
* **Scope.** A metric, widget or report is ``personal`` (about one person: the request is asked for each person who turned
  it on, and their id comes in the ``X-Sonara-User`` header, ``request.user_id``) or about the ``server`` (for holders of
  ``permission``, ``system.manage`` by default). An ``export`` is made for one person too. ``fields`` is the form each person
  fills in (``request["config"]``), so only personal extensions and file formats have one; settings of the whole server belong
  in ``config_schema``.
* **Calls.** ``POST /sonara/v1/insights/<key>/<operation>``, signed like every request, from Sonara's background jobs only,
  never while someone waits. Sonara waits ``timeout_ms`` (500-10,000, 5,000 by default), reads at most 300 KB of JSON (1 MB
  for a file) and keeps the answer. It asks for a metric and for charges again every ``refresh_hours`` (1-720, 24 by
  default): a metric for ``first_days`` the first time and for the last 35 days afterwards. It asks for a widget or a report
  when somebody opens one whose answer is older than that, and for labels of new recordings within an hour, at most 200 in
  a call, and of all of them again every ``refresh_hours``.
* **What is sent** (privacy). Something about a person only after they turned this one extension on for themselves, and then
  only those of its ``inputs`` (:data:`INPUTS`) they ticked: plays and listening time per day, their 100 most played artists,
  200 tracks and 50 genres, without what their library restrictions hide. The others are in ``withheld``, so an extension has
  to do without them. A file format gets the table a person exports, as they see it, names of music included; a table that
  names other people is never sent. Labels are asked with titles and artists of the library's recordings, not with who
  played them. Never single plays or the times of plays, and nobody's name or account. When somebody turns an extension
  off, Sonara deletes what the module said about them and doesn't tell the module: don't keep what you were sent.
* **Answers.** :func:`answer_problems` checks one the way Sonara does. When anything in one doesn't fit, or the module doesn't
  answer in time or answers with an error, Sonara uses none of it: what it knew before stays with a note, and it waits longer
  before each new try. A day that is left out, or whose value is null, isn't known, and never shown as 0. Texts become plain
  text, and blocks can't have links, buttons or tracks.
* **Testing.** :func:`sample_request` builds a made-up request of each kind, and ``SonaraHarness.insights()``
  (:mod:`sonara_sdk.testing`) calls an extension as Sonara does and checks its answer.
"""

from __future__ import annotations

import base64
import binascii
import json
import re
from collections.abc import Callable, Collection, Mapping, Sequence
from datetime import date, timedelta
from typing import Any, NotRequired, Required, TypedDict

from sonara_sdk.blend import _number, _plain
from sonara_sdk.manifest import (
    INSIGHTS_COMBINE,
    INSIGHTS_EXTENSION_KEY,
    INSIGHTS_FILES,
    INSIGHTS_FIRST_DAYS,
    INSIGHTS_INPUTS,
    INSIGHTS_KINDS,
    INSIGHTS_LABELS_NEED,
    INSIGHTS_PATH,
    INSIGHTS_PERMISSION,
    INSIGHTS_READERS,
    INSIGHTS_REFRESH_HOURS,
    INSIGHTS_SCOPED,
    INSIGHTS_SCOPES,
    INSIGHTS_SINCE,
    INSIGHTS_TIMEOUT_MS,
    INSIGHTS_UNITS,
    insights_extension_problems,
)

PERMISSION = INSIGHTS_PERMISSION
SINCE = INSIGHTS_SINCE
KINDS = INSIGHTS_KINDS  # kind -> operation
PATH = INSIGHTS_PATH
KEY = INSIGHTS_EXTENSION_KEY
SCOPED = INSIGHTS_SCOPED
SCOPES = INSIGHTS_SCOPES
INPUTS = INSIGHTS_INPUTS  # scope -> input -> the module permission it needs
LABELS_NEED = INSIGHTS_LABELS_NEED
READERS = INSIGHTS_READERS
UNITS = INSIGHTS_UNITS
COMBINE = INSIGHTS_COMBINE
FILES = INSIGHTS_FILES  # file -> media type
REFRESH_HOURS, FIRST_DAYS, TIMEOUT_MS = INSIGHTS_REFRESH_HOURS, INSIGHTS_FIRST_DAYS, INSIGHTS_TIMEOUT_MS
VERSION = 1  # "version" in every request; goes up when a call changes in a way modules must know
# What each request holds: every kind has these, then its own.
REQUEST_FIELDS = ("version", "kind", "scope", "config")
KIND_REQUEST_FIELDS: dict[str, tuple[str, ...]] = {
    "metric": ("from", "to", "inputs", "withheld"), "dimension": ("recordings",),
    "report": ("from", "to", "inputs", "withheld"), "widget": ("from", "to", "inputs", "withheld"),
    "billing": ("from", "to", "providers"), "export": ("title", "period", "columns", "rows", "totals", "currency"),
}  # fmt: skip
RESPONSE_FIELDS: dict[str, tuple[str, ...]] = {
    "metric": ("values", "currency"), "dimension": ("values", "labels"), "report": ("title", "blocks"),
    "widget": ("title", "blocks"), "billing": ("charges",), "export": ("text", "base64"),
}  # fmt: skip
INPUT_FIELDS: dict[str, tuple[str, ...]] = {
    "listening_days": ("day", "plays", "listened_ms"), "top_artists": ("name", "musicbrainz_id", "plays", "listened_ms"),
    "top_tracks": ("title", "artists", "album", "year", "duration_ms", "isrc", "musicbrainz_recording_id", "plays",
                   "listened_ms"),
    "top_genres": ("name", "plays", "listened_ms"), "library_totals": ("tracks", "albums", "artists", "duration_ms"),
}  # fmt: skip
TOP = {"top_artists": 100, "top_tracks": 200, "top_genres": 50}  # how many of each are sent at most
RECORDING_FIELDS = ("ref", "title", "artists", "album", "year", "duration_ms", "isrc", "musicbrainz_recording_id")
PROVIDER_FIELDS = ("ref", "kind", "flavor")
COLUMN_FIELDS = ("key", "label", "kind", "unit", "basis")
VALUE_FIELDS, LABEL_FIELDS = ("day", "value"), ("id", "label")
CHARGE_FIELDS = ("provider", "from", "to", "amount", "currency", "final")
AGAIN_DAYS, BILLING_DAYS = 35, 400  # the days a metric is asked for again, and the days of charges Sonara asks for
MAX_RECORDINGS, MAX_ROWS = 200, 5000  # in a dimension's request, and in an export's
MAX_VALUES, MAX_CHARGES, MAX_CHARGE_DAYS = 4000, 200, 366
MAX_LABELS = 50  # for the whole library
MAX_LABELS_PER_RECORDING = {"usual": 1, "multiple": 5}
LABEL_ID = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,63}$")
MAX_BLOCKS = {"widget": 6, "report": 40}
MAX_CHARTS = {"widget": 2, "report": 12}
BLOCKS = ("heading", "text", "stats", "list", "table", "badge", "divider", "chips", "properties", "progress", "callout",
          "chart")  # fmt: skip
CHART_FIELDS = ("type", "chart", "title", "unit", "currency", "estimated", "along", "points", "series")
CHARTS: dict[str, tuple[int, bool]] = {  # a chart -> how many series at most, and whether it runs along time only
    "line": (6, True), "area": (6, True), "bar": (6, False), "donut": (1, False), "radar": (6, False),
    "table": (6, False),
}  # fmt: skip
ALONG = ("name", "day", "week", "month", "quarter", "year")
MAX_POINTS = {"name": 50, "time": 1000}
MAX_FILE_BYTES = 700_000
MAX_JSON_RESPONSE, MAX_EXPORT_RESPONSE = 300_000, 1_000_000
CURRENCY = re.compile(r"^[A-Z]{3}$")  # ISO 4217

# --- what is sent -----------------------------------------------------------------------------------------------------


class ListeningDay(TypedDict):
    day: str  # "2026-12-18", in the person's time zone; a day without listening is left out
    plays: int
    listened_ms: int


class TopArtist(TypedDict):
    name: str
    musicbrainz_id: str | None
    plays: int
    listened_ms: int


class TopTrack(TypedDict):
    title: str
    artists: list[str]
    album: str | None
    year: NotRequired[int | None]  # this and the next three only for tracks that are in the library
    duration_ms: NotRequired[int | None]
    isrc: NotRequired[str | None]
    musicbrainz_recording_id: NotRequired[str | None]
    plays: int
    listened_ms: int


class TopGenre(TypedDict):
    name: str
    plays: int
    listened_ms: int


class LibraryTotals(TypedDict):
    tracks: int
    albums: int
    artists: int
    duration_ms: int


class Inputs(TypedDict, total=False):
    """Only what the extension asks for and, about a person, what they allow (:data:`TOP`: the most played first)."""

    listening_days: list[ListeningDay]
    top_artists: list[TopArtist]
    top_tracks: list[TopTrack]
    top_genres: list[TopGenre]
    library_totals: LibraryTotals  # scope server


class Recording(TypedDict):
    ref: str  # r1…: means something in one request only
    title: str
    artists: list[str]
    album: str | None
    year: int | None
    duration_ms: int | None
    isrc: str | None
    musicbrainz_recording_id: str | None


class Provider(TypedDict):
    ref: str  # the provider's id, as Storage shows it: several accounts are told apart by the module's own settings
    kind: str  # "s3", or "module" (a module's storage adapter); folders and network shares are never sent
    flavor: str  # "aws", "b2", "wasabi"…; of a module's adapter, "<module id>:<key>"


class Column(TypedDict):
    key: str
    label: str
    kind: str  # "dimension" (names, days…) or "metric" (numbers)
    unit: str | None
    basis: str  # "measured", "estimated" or "incomplete" (counted, but a part wasn't recorded)


# "from" is a keyword, so these are written as calls.
Period = TypedDict("Period", {"from": str | None, "to": str | None, "label": str | None})
_About = TypedDict("_About", {"version": int, "kind": str, "scope": str | None, "config": dict[str, Any], "from": str,
                              "to": str, "inputs": Inputs, "withheld": list[str]})  # fmt: skip


class MetricRequest(_About):
    """Days from ``from`` to ``to``, both included."""


class ContentRequest(_About):
    """A widget or a report for the days from ``from`` to ``to``, both included."""


class DimensionRequest(TypedDict):
    version: int
    kind: str
    scope: None
    config: dict[str, Any]  # empty
    recordings: list[Recording]  # at most 200


BillingRequest = TypedDict("BillingRequest", {"version": int, "kind": str, "scope": None, "config": dict[str, Any],
                                              "from": str, "to": str, "providers": list[Provider]})  # fmt: skip


class ExportRequest(TypedDict):
    """What somebody exports, as they see it, without ids: a row has a value for each column (a name or a label for a
    ``dimension``, a number for a ``metric``, None: not known)."""

    version: int
    kind: str
    scope: None
    config: dict[str, Any]
    title: str
    period: Period
    columns: list[Column]
    rows: list[list[str | int | float | None]]  # at most 5,000
    totals: dict[str, int | float | None]  # column key: its total, None when there is none
    currency: str | None


# --- what may come back ---------------------------------------------------------------------------------------------


class Value(TypedDict):
    day: str  # one of the days asked for, each at most once
    value: int | float | None  # None: not known


class MetricAnswer(TypedDict, total=False):
    values: Required[list[Value]]
    currency: str | None  # ISO 4217, needed for the unit "money"


class LabelName(TypedDict):
    id: str  # LABEL_ID
    label: str  # shown up to 60 characters


class DimensionAnswer(TypedDict, total=False):
    values: list[LabelName]  # the labels' names: sending one once a round is enough
    labels: dict[str, list[str]]  # recording ref: ids of labels; one left out has none


class Series(TypedDict):
    label: str
    values: list[int | float | None]  # one per point; None: not known


class Chart(TypedDict, total=False):
    """Numbers that Sonara draws like its own (:func:`chart` makes one)."""

    type: Required[str]  # "chart"
    chart: Required[str]  # CHARTS
    title: str | None
    unit: str  # UNITS, "count" by default
    currency: str | None  # needed for the unit "money"
    estimated: bool
    along: str  # ALONG: what the points are, "name" by default
    # names, or days, weeks (their first day), months ("2026-12"), quarters ("2026-Q4") or years in their order
    points: Required[list[str]]
    series: Required[list[Series]]


class ContentAnswer(TypedDict, total=False):
    """Of a widget or a report. The blocks of :mod:`sonara_sdk.ui` in :data:`BLOCKS`, without links and track ids, and
    :class:`Chart`."""

    title: str | None
    blocks: Required[list[dict[str, Any]]]


Charge = TypedDict("Charge", {"provider": str, "from": str, "to": str, "amount": int | float, "currency": str,
                              "final": NotRequired[bool]})  # fmt: skip
"""What a provider (its ``ref``) charged for some days, both included, at most 366. ``final``: the bill is closed."""


class BillingAnswer(TypedDict):
    charges: list[Charge]  # at most 200


class ExportAnswer(TypedDict, total=False):
    """Exactly one of the two; :func:`file_answer` makes it (a handler may also return the ``str`` or ``bytes``)."""

    text: str
    base64: str


class InsightsRequest(dict[str, Any]):
    """One call from Sonara: the request body as a dict (``request["config"]``, ``request["inputs"]``…), with the
    extension's ``key`` and ``kind``, ``user_id`` (the person a personal extension or a file is for, from
    ``X-Sonara-User``; None for the others) and the request's ``headers``."""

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
    def first(self) -> date | None:
        """The first day asked for (``from``)."""
        return _day(self.get("from"))

    @property
    def last(self) -> date | None:
        """The last day asked for (``to``), included."""
        return _day(self.get("to"))

    @property
    def inputs(self) -> Inputs:
        """What the person allows, or the library's totals: ask with ``inputs.get(…)``, as any of them may be missing."""
        value = self.get("inputs")
        return value if isinstance(value, dict) else {}  # type: ignore[return-value]

    @property
    def withheld(self) -> list[str]:
        """The inputs the extension asks for and the person keeps to themselves."""
        value = self.get("withheld")
        return value if isinstance(value, list) else []

    @property
    def recordings(self) -> list[Recording]:
        value = self.get("recordings")
        return value if isinstance(value, list) else []

    @property
    def providers(self) -> list[Provider]:
        value = self.get("providers")
        return value if isinstance(value, list) else []


Handler = Callable[[InsightsRequest], Any]


def extension_spec(key: str, *, kind: str, label: str, description: str | None = None, scope: str | None = None,
                   permission: str | None = None, inputs: Sequence[str] = (),
                   fields: Mapping[str, Mapping[str, Any]] | None = None, refresh_hours: int | None = None,
                   timeout_ms: int | None = None, unit: str | None = None, combine: str | None = None,
                   first_days: int | None = None, multiple: bool | None = None,
                   file: str | None = None) -> dict[str, Any]:  # fmt: skip
    """The manifest entry of one extension (``insights_extensions``). Raises ValueError for one Sonara would refuse;
    :meth:`~sonara_sdk.manifest.Manifest.check` checks what it needs of the rest of the manifest."""
    spec: dict[str, Any] = {"key": key, "kind": kind, "label": label}
    given = {"description": description, "scope": scope, "permission": permission, "inputs": list(inputs) or None,
             "fields": {name: dict(field) for name, field in (fields or {}).items()} or None,
             "refresh_hours": refresh_hours, "timeout_ms": timeout_ms, "unit": unit, "combine": combine,
             "first_days": first_days, "multiple": multiple, "file": file}  # fmt: skip
    spec |= {name: value for name, value in given.items() if value is not None}
    problems = insights_extension_problems(f"Insights extension {key!r}", spec)
    if problems:
        raise ValueError("; ".join(problems))
    return spec


def chart(kind: str, points: Sequence[str], series: Mapping[str, Sequence[int | float | None]], *,
          title: str | None = None, unit: str = "count", currency: str | None = None, along: str = "name",
          estimated: bool = False) -> dict[str, Any]:  # fmt: skip
    """A chart for a widget or report: ``chart("bar", ["2026-10", "2026-11"], {"Hours slept": [212, None]},
    along="month")``. ``kind`` is one of :data:`CHARTS`; each series (by its name) has one value per point, None for what
    isn't known."""
    out: dict[str, Any] = {"type": "chart", "chart": kind, "unit": unit, "along": along, "points": list(points),
                           "series": [{"label": label, "values": list(values)} for label, values in series.items()]}  # fmt: skip
    if title is not None:
        out["title"] = title
    if currency is not None:
        out["currency"] = currency
    if estimated:
        out["estimated"] = True
    return out


def file_answer(content: str | bytes | bytearray) -> dict[str, Any]:
    """An ``export`` answer from a file's text or bytes (a handler may also return them themselves)."""
    if isinstance(content, str):
        return {"text": content}
    return {"base64": base64.b64encode(bytes(content)).decode("ascii")}


# --- made-up requests for tests -------------------------------------------------------------------------------------

_LAST = date(2026, 12, 18)
_ARTISTS = ("The Paper Lanterns", "Ada Quiet", "Kōen", "North of Harbour", "Los Vecinos", "Marrow & Pine")
_TITLES = ("Low Tide", "Second Window", "Kites", "A Longer Night", "Cinnamon", "The Last Tram", "Undertow", "Halves")
_GENRES = ("Rock", "Pop", "Electronic", "Jazz", "Hip hop", "Folk", "Soul", "Classical")


def _recording_facts(n: int) -> dict[str, Any]:
    """A made-up recording of the library (``n`` from 1). Every fifth has no year, ISRC or MusicBrainz id."""
    known = n % 5 != 0
    return {
        "title": _TITLES[(n - 1) % len(_TITLES)] + (f" {n}" if n > len(_TITLES) else ""),
        "artists": [_ARTISTS[(n - 1) % len(_ARTISTS)]] + ([_ARTISTS[n % len(_ARTISTS)]] if n % 4 == 0 else []),
        "album": f"Album {(n - 1) // 4 + 1}" if n % 6 else None, "year": 1970 + (7 * n) % 55 if known else None,
        "duration_ms": 150_000 + 11_000 * (n % 13), "isrc": f"QZES5{20 + n % 6}{n:05d}" if known else None,
        "musicbrainz_recording_id": f"00000000-0000-4000-8000-{n:012d}" if known else None,
    }  # fmt: skip


def _input(name: str, first: date, last: date) -> Any:
    if name == "listening_days":  # every seventh day has no listening, so it isn't there
        days = ((first + timedelta(days=i), 3 + (5 * i) % 17) for i in range((last - first).days + 1) if i % 7 != 5)
        return [{"day": day.isoformat(), "plays": plays, "listened_ms": 195_000 * plays} for day, plays in days]
    if name == "library_totals":
        return {"tracks": 8214, "albums": 702, "artists": 411, "duration_ms": 1_971_360_000}
    counts = [{"plays": 60 // n, "listened_ms": 195_000 * (60 // n)} for n in range(1, 7)]
    if name == "top_artists":
        return [{"name": artist, "musicbrainz_id": f"00000000-0000-4000-9000-{n:012d}" if n % 3 else None, **count}
                for n, (artist, count) in enumerate(zip(_ARTISTS, counts, strict=True), 1)]  # fmt: skip
    if name == "top_genres":
        return [{"name": genre, **count} for genre, count in zip(_GENRES[:6], counts, strict=True)]
    tracks = [{**_recording_facts(n), **count} for n, count in enumerate(counts, 1)]
    played_elsewhere = {"title": "Somewhere Else", "artists": ["Ada Quiet"], "album": None, "plays": 2,
                        "listened_ms": 390_000}  # fmt: skip
    return [*tracks, played_elsewhere]  # the last one isn't in the library, so less is known about it


def sample_request(kind: str, *, scope: str | None = None, inputs: Sequence[str] = (), withheld: Sequence[str] = (),
                   config: Mapping[str, Any] | None = None, days: int = 30, last: date | str | None = None,
                   recordings: int = 8, providers: int = 2, rows: int = 6) -> dict[str, Any]:  # fmt: skip
    """A request of ``kind`` as Sonara sends it, with made-up data, for tests. ``inputs`` are the ones the extension asks
    for and ``withheld`` those of them the person keeps to themselves; a metric, widget or report is about ``days`` days up
    to ``last`` (2026-12-18 by default) and ``scope`` (``personal`` by default). ``config`` is what the person chose
    (``SonaraHarness.insights`` fills in the fields' defaults)."""
    if kind not in KINDS:
        raise ValueError(f"unknown kind of Insights extension {kind!r} (one of {', '.join(KINDS)})")
    if kind in SCOPED:
        scope = scope or "personal"
        if scope not in SCOPES:
            raise ValueError("scope: personal or server")
        unknown = [name for name in inputs if name not in INPUTS[scope]]
        if unknown or [name for name in withheld if name not in inputs]:
            raise ValueError(f"inputs are among {', '.join(INPUTS[scope])}, and withheld among the inputs")
        if withheld and scope == "server":
            raise ValueError("only a person withholds an input")
    request: dict[str, Any] = {"version": VERSION, "kind": kind, "scope": scope if kind in SCOPED else None,
                               "config": dict(config or {})}  # fmt: skip
    to = _LAST if last is None else last if isinstance(last, date) else date.fromisoformat(last)
    since = to - timedelta(days=(BILLING_DAYS if kind == "billing" else max(1, days)) - 1)
    period = {"from": since.isoformat(), "to": to.isoformat()}
    if kind == "dimension":
        if not 1 <= recordings <= MAX_RECORDINGS:
            raise ValueError(f"1 to {MAX_RECORDINGS} recordings")
        request["recordings"] = [{"ref": f"r{n}", **_recording_facts(n)} for n in range(1, recordings + 1)]
    elif kind == "billing":
        kinds = (("s3", "wasabi"), ("s3", "b2"), ("module", "community.example.disk:disk"))
        request |= {**period, "providers": [
            {"ref": f"00000000-0000-4000-a000-{n:012d}", "kind": kinds[(n - 1) % 3][0], "flavor": kinds[(n - 1) % 3][1]}
            for n in range(1, max(1, providers) + 1)]}  # fmt: skip
    elif kind == "export":
        request |= _table(rows, {**period, "label": f"Last {max(1, days)} days"})
    else:
        request |= {**period, "inputs": {name: _input(name, since, to) for name in inputs if name not in withheld},
                    "withheld": [name for name in inputs if name in withheld]}  # fmt: skip
    return request


def _table(rows: int, period: dict[str, Any]) -> dict[str, Any]:
    """Artists with plays and listening time. The average has no total, and the last row's isn't known."""
    if not 0 <= rows <= MAX_ROWS:
        raise ValueError(f"0 to {MAX_ROWS:,} rows")
    names = [_ARTISTS[i % len(_ARTISTS)] + (f" {i + 1}" if i >= len(_ARTISTS) else "") for i in range(rows)]
    plays = [max(1, 60 - 7 * i) for i in range(rows)]
    return {
        "title": "Top artists", "period": period,
        "columns": [
            {"key": "artist", "label": "Artist", "kind": "dimension", "unit": None, "basis": "measured"},
            {"key": "plays", "label": "Plays", "kind": "metric", "unit": "count", "basis": "measured"},
            {"key": "time", "label": "Listening time", "kind": "metric", "unit": "ms", "basis": "measured"},
            {"key": "completion", "label": "Completion", "kind": "metric", "unit": "percent", "basis": "incomplete"},
        ],
        "rows": [[name, count, 195_000 * count, 80.5 if i < rows - 1 else None]
                 for i, (name, count) in enumerate(zip(names, plays, strict=True))],
        "totals": {"plays": sum(plays), "time": 195_000 * sum(plays), "completion": None}, "currency": None,
    }  # fmt: skip


# --- checking an answer the way Sonara does -------------------------------------------------------------------------

_DAY = re.compile(r"^\d{4}-\d\d-\d\d$")
_MAX_AMOUNT = 1e15
_TONES = ("neutral", "good", "warning", "bad")


def _day(value: Any) -> date | None:
    if not isinstance(value, str) or not _DAY.fullmatch(value):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _point(along: str, value: str) -> bool:
    """Whether a chart's point is a day, a week's first day, a month, a quarter or a year."""
    if along in ("day", "week"):
        return _day(value) is not None
    pattern = {"month": r"\d{4}-(0[1-9]|1[0-2])", "quarter": r"\d{4}-Q[1-4]"}.get(along, r"\d{4}")
    return re.fullmatch(pattern, value) is not None and not value.startswith("0000")


class _Checker:
    def __init__(self, request: Mapping[str, Any], kind: str, spec: Mapping[str, Any],
                 known: Collection[str] | None) -> None:  # fmt: skip
        self.problems: list[str] = []
        self.request, self.kind, self.spec, self.known = request, kind, spec, known

    def add(self, where: str, problem: str) -> None:
        self.problems.append(f"{where}: {problem}")

    def refs(self, name: str) -> set[Any]:
        return {item.get("ref") for item in self.request.get(name) or [] if isinstance(item, Mapping)}

    def items(self, value: Any, where: str, most: int, *, least: int = 0) -> list[Any]:
        if isinstance(value, list) and least <= len(value) <= most:
            return value
        size = "one entry" if least == most else f"{least} to {most} entries" if least else f"at most {most} entries"
        self.add(where, f"a list of {size}")
        return []

    def text(self, value: Any, where: str, limit: int, *, optional: bool = False) -> None:
        if not (value is None and optional) and not (isinstance(value, str) and len(value) <= limit):
            self.add(where, f"text of at most {limit} characters")

    def currency(self, value: Any, where: str, unit: Any) -> None:
        """Optional, but needed for amounts of money."""
        if value is None:
            if unit == "money":
                self.add(where, "needed for amounts of money (ISO 4217, like EUR)")
        elif not isinstance(value, str) or not CURRENCY.fullmatch(value):
            self.add(where, "three capital letters like EUR")


def _metric(check: _Checker, answer: Mapping[str, Any]) -> None:
    first, last = _day(check.request.get("from")), _day(check.request.get("to"))
    seen: set[str] = set()
    for n, item in enumerate(check.items(answer.get("values"), "values", MAX_VALUES)):
        where = f"values.{n}"
        if not isinstance(item, dict):
            check.add(where, "an object with day and value")
            continue
        day = _day(item.get("day"))
        if day is None:
            check.add(f"{where}.day", "a day like 2026-12-18")
        elif first is not None and last is not None and not first <= day <= last:
            check.add(f"{where}.day", "a day that wasn't asked for")
        elif item["day"] in seen:
            check.add(f"{where}.day", "a day is there twice")
        else:
            seen.add(item["day"])
        value = item.get("value")
        if "value" not in item or not (value is None or (_number(value) and abs(value) <= _MAX_AMOUNT)):
            check.add(f"{where}.value", "required: a number, or null for a day that isn't known")
    check.currency(answer.get("currency"), "currency", check.spec.get("unit"))


def _dimension(check: _Checker, answer: Mapping[str, Any]) -> None:
    names = set(check.known or ())
    for n, item in enumerate(check.items(answer.get("values", []), "values", MAX_LABELS)):
        where = f"values.{n}"
        if not isinstance(item, dict):
            check.add(where, "an object with id and label")
            continue
        label_id, label = item.get("id"), item.get("label")
        if not isinstance(label_id, str) or not LABEL_ID.fullmatch(label_id):
            check.add(f"{where}.id", "1-64 lower case letters, digits, _ . and -, starting with a letter or digit")
        else:
            names.add(label_id)
        if not isinstance(label, str) or not 1 <= len(label) <= 200 or not _plain(label, 60):
            check.add(f"{where}.label", "text of 1 to 200 characters")
    if len(names) > MAX_LABELS:
        check.add("values", f"at most {MAX_LABELS} labels for the whole library")
    labels = answer.get("labels", {})
    if not isinstance(labels, dict):
        check.add("labels", "an object: recording ref, then a list of label ids")
        return
    most = MAX_LABELS_PER_RECORDING["multiple" if check.spec.get("multiple") else "usual"]
    sent = check.refs("recordings")
    for ref, ids in labels.items():
        where = f"labels.{ref}"
        if ref not in sent:
            check.add(where, "not a recording of this request")
        if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
            check.add(where, "a list of label ids")
        elif len(ids) > most or len(set(ids)) != len(ids):
            check.add(where, f"at most {most} different label{'s' if most > 1 else ''} for a recording")
        elif check.known is not None and (missing := [i for i in ids if i not in names]):
            check.add(where, f"{missing[0]!r} isn't in values")


# A block's texts (name: most characters), then those that may be missing.
_TEXTS: dict[str, tuple[dict[str, int], dict[str, int]]] = {
    "heading": ({"text": 120}, {}), "text": ({"text": 2000}, {}), "badge": ({"text": 30}, {}), "divider": ({}, {}),
    "progress": ({"label": 80}, {"hint": 120}), "callout": ({"text": 1000}, {"title": 100}),
}  # fmt: skip
# The blocks that are lists of items: how many, then an item's texts as above and whether one may have a link elsewhere.
_LISTS: dict[str, tuple[int, dict[str, int], dict[str, int], tuple[str, ...]]] = {
    "stats": (8, {"label": 60, "value": 40}, {"hint": 120}, ()),
    "list": (50, {"title": 120}, {"subtitle": 200, "badge": 20}, ("href", "track_id")),
    "chips": (20, {"text": 40}, {}, ("href",)), "properties": (30, {"label": 60, "value": 300}, {}, ("href",)),
}  # fmt: skip


def _texts(check: _Checker, where: str, item: Mapping[str, Any], needed: Mapping[str, int], optional: Mapping[str, int],
           others: Collection[str] = ()) -> None:  # fmt: skip
    for name in item:
        if name not in needed and name not in optional and name not in others:
            check.add(where, f"unknown field {name}")
    for name, limit in needed.items():
        check.text(item.get(name), f"{where}.{name}", limit)
    for name, limit in optional.items():
        check.text(item.get(name), f"{where}.{name}", limit, optional=True)


def _block(check: _Checker, where: str, block: Mapping[str, Any]) -> None:
    kind = block.get("type")
    if kind == "chart":
        _chart(check, where, block)
    elif kind in _LISTS:
        most, needed, optional, links = _LISTS[kind]
        _texts(check, where, block, {}, {}, ("type", "items"))
        for n, item in enumerate(check.items(block.get("items"), f"{where}.items", most)):
            at = f"{where}.items.{n}"
            if not isinstance(item, dict):
                check.add(at, f"an object with {' and '.join(needed)}")
                continue
            _texts(check, at, item, needed, optional, (*links, "type") if kind == "stats" else links)
            if kind == "stats" and item.get("type", "stat") != "stat":
                check.add(f"{at}.type", "stat")
            for name in links:
                if item.get(name) is not None:
                    check.add(f"{at}.{name}", "no links and no track ids in Insights")
    elif kind == "table":
        _texts(check, where, block, {}, {}, ("type", "columns", "rows"))
        if not all(isinstance(c, str) for c in check.items(block.get("columns"), f"{where}.columns", 8)):
            check.add(f"{where}.columns", "texts")
        for n, row in enumerate(check.items(block.get("rows"), f"{where}.rows", 100)):
            if not (isinstance(row, list) and len(row) <= 8 and all(isinstance(c, str) and len(c) <= 200 for c in row)):
                check.add(f"{where}.rows.{n}", "at most 8 texts of at most 200 characters")
    else:
        needed, optional = _TEXTS[str(kind)]
        _texts(check, where, block, needed, optional,
               {"badge": ("type", "tone"), "callout": ("type", "tone"), "progress": ("type", "value", "max")}.get(str(kind), ("type",)))  # fmt: skip
        if kind in ("badge", "callout") and block.get("tone", "neutral") not in _TONES:
            check.add(f"{where}.tone", f"one of {', '.join(_TONES)}")
        if kind == "progress":
            value: Any = block.get("value")
            full: Any = block.get("max")
            if not (_number(value) and value >= 0):
                check.add(f"{where}.value", "a number of at least 0")
            if not (_number(full) and full > 0):
                check.add(f"{where}.max", "a number above 0")


def _chart(check: _Checker, where: str, block: Mapping[str, Any]) -> None:
    _texts(check, where, block, {}, {"title": 100}, CHART_FIELDS)
    kind, along, unit = block.get("chart"), block.get("along", "name"), block.get("unit", "count")
    if not isinstance(kind, str) or kind not in CHARTS:
        check.add(f"{where}.chart", f"one of {', '.join(CHARTS)}")
        return
    most, timed = CHARTS[kind]
    if along not in ALONG:
        check.add(f"{where}.along", f"one of {', '.join(ALONG)}")
        return
    if timed and along == "name":
        check.add(where, f"a {kind} chart runs along time (along: {', '.join(ALONG[1:])})")
    if unit not in UNITS:
        check.add(f"{where}.unit", f"one of {', '.join(UNITS)}")
    check.currency(block.get("currency"), f"{where}.currency", unit)
    if not isinstance(block.get("estimated", False), bool):
        check.add(f"{where}.estimated", "true or false")
    points = check.items(
        block.get("points"), f"{where}.points", MAX_POINTS["name" if along == "name" else "time"], least=1
    )
    if not all(isinstance(p, str) for p in points):
        check.add(f"{where}.points", "texts")
    elif along == "name" and not all(1 <= len(p) <= 100 for p in points):
        check.add(f"{where}.points", "names of 1 to 100 characters")
    elif along != "name" and not all(_point(along, p) for p in points):
        check.add(f"{where}.points", "points along time look like 2026-12-18, 2026-12, 2026-Q4 or 2026")
    elif len(set(points)) != len(points):
        check.add(f"{where}.points", "a point is there twice")
    elif along != "name" and points != sorted(points):
        check.add(f"{where}.points", "points along time are in their order")
    for n, series in enumerate(check.items(block.get("series"), f"{where}.series", most, least=1)):
        at = f"{where}.series.{n}"
        if not isinstance(series, dict):
            check.add(at, "an object with label and values")
            continue
        _texts(check, at, series, {"label": 60}, {}, ("values",))
        if series.get("label") == "":
            check.add(f"{at}.label", "needs text")
        values = series.get("values")
        if not isinstance(values, list) or (points and len(values) != len(points)):
            check.add(f"{at}.values", "one value per point")
        elif not all(v is None or (_number(v) and abs(v) <= _MAX_AMOUNT) for v in values):
            check.add(f"{at}.values", "numbers, or null for what isn't known")
        elif kind == "donut" and any(v is not None and v < 0 for v in values):
            check.add(f"{at}.values", "parts of a whole can't be negative")


def _content(check: _Checker, answer: Mapping[str, Any]) -> None:
    check.text(answer.get("title"), "title", 100, optional=True)
    blocks = check.items(answer.get("blocks"), "blocks", MAX_BLOCKS[check.kind], least=1)
    for n, block in enumerate(blocks):
        if not isinstance(block, dict) or block.get("type") not in BLOCKS:
            check.add(f"blocks.{n}.type", f"one of {', '.join(BLOCKS)}")
        else:
            _block(check, f"blocks.{n}", block)
    if sum(isinstance(b, dict) and b.get("type") == "chart" for b in blocks) > MAX_CHARTS[check.kind]:
        check.add("blocks", f"at most {MAX_CHARTS[check.kind]} charts in a {check.kind}")


def _billing(check: _Checker, answer: Mapping[str, Any]) -> None:
    providers, seen = check.refs("providers"), set()
    for n, charge in enumerate(check.items(answer.get("charges"), "charges", MAX_CHARGES)):
        where = f"charges.{n}"
        if not isinstance(charge, dict):
            check.add(where, f"an object with {', '.join(CHARGE_FIELDS)}")
            continue
        provider, amount = charge.get("provider"), charge.get("amount")
        if not isinstance(provider, str) or provider not in providers:
            check.add(f"{where}.provider", "not a provider of this request")
        first, last = _day(charge.get("from")), _day(charge.get("to"))
        if first is None or last is None:
            check.add(where, "from and to: days like 2026-12-18")
        elif not first <= last or (last - first).days > MAX_CHARGE_DAYS:
            check.add(where, f"a charge is for 1 to {MAX_CHARGE_DAYS} days")
        elif (str(provider), first, last) in seen:
            check.add(where, "the same days are there twice")
        else:
            seen.add((str(provider), first, last))
        if not _number(amount) or not 0 <= amount <= 1e9:  # type: ignore[operator]
            check.add(f"{where}.amount", "a number from 0 to 1,000,000,000")
        check.currency(charge.get("currency"), f"{where}.currency", "money")
        if not isinstance(charge.get("final", False), bool):
            check.add(f"{where}.final", "true or false")


def _export(check: _Checker, answer: Mapping[str, Any]) -> None:
    text, encoded = answer.get("text"), answer.get("base64")
    for name, value in (("text", text), ("base64", encoded)):
        if value is not None and not isinstance(value, str):
            check.add(name, "must be text")
            return
    if (text is None) == (encoded is None):
        check.add("file", "exactly one of text and base64")
        return
    if text is not None:
        content = text.encode("utf-8", "replace")
    else:
        try:
            content = base64.b64decode(re.sub(r"\s+", "", encoded or ""), validate=True)
        except (binascii.Error, ValueError):
            check.add("base64", "can't be read")
            return
    if not content:
        check.add("file", "empty")
    elif len(content) > MAX_FILE_BYTES:
        check.add("file", f"at most {MAX_FILE_BYTES:,} bytes")


_CHECKS: dict[str, Callable[[_Checker, Mapping[str, Any]], None]] = {
    "metric": _metric, "dimension": _dimension, "widget": _content, "report": _content, "billing": _billing,
    "export": _export,
}  # fmt: skip


def answer_problems(request: Mapping[str, Any], answer: Any, spec: Mapping[str, Any] | None = None, *,
                    known: Collection[str] | None = ()) -> list[str]:  # fmt: skip
    """What Sonara would refuse in ``answer`` to ``request`` (empty: it would use it): its shape, sizes and ranges, and
    that its days, recordings and providers are the request's. One problem is enough for Sonara to drop the whole answer.

    ``spec`` is the extension's entry in the manifest: its ``unit`` says whether a metric needs a ``currency``, and
    ``multiple`` how many labels a recording may have. ``known`` are the ids of labels sent earlier in the same round of a
    dimension (names need only be sent once a round); None: they can't be told, so a label without a name is no problem.
    A number in quotes isn't a number here; in a chart or a progress block Sonara would read one."""
    kind = request.get("kind")
    if kind not in _CHECKS:
        return [f"kind: unknown kind of Insights extension {kind!r}"]
    if not isinstance(answer, dict):
        return ["the answer is not a JSON object"]
    try:
        size = len(json.dumps(answer, allow_nan=False).encode())
    except (TypeError, ValueError):
        return ["the answer isn't plain JSON (finite numbers, text, true, false, null, lists and objects only)"]
    most = MAX_EXPORT_RESPONSE if kind == "export" else MAX_JSON_RESPONSE
    check = _Checker(request, kind, spec or {}, known)
    if size > most:
        check.problems.append(f"the answer is larger than {most:,} bytes")
    _CHECKS[kind](check, answer)
    return check.problems
