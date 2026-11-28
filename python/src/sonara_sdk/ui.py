"""Declarative interface blocks (the only content Sonara shows for modules: no HTML, no script), and the answer
to seek bar marker requests (:func:`markers`)."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any, Literal

Tone = Literal["neutral", "good", "warning", "bad"]
MarkerKind = Literal["chapter", "cue", "highlight"]


def _href(href: str) -> str:
    if not href.startswith(("https://", "/")):
        raise ValueError("links must be https:// addresses or Sonara paths")
    return href


def page(title: str | None = None, *blocks: dict[str, Any], refresh_s: int | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"blocks": list(blocks)}
    if title:
        out["title"] = title
    if refresh_s:
        out["refresh_s"] = refresh_s
    return out


def heading(text: str) -> dict[str, Any]:
    return {"type": "heading", "text": text[:120]}


def text(value: str) -> dict[str, Any]:
    return {"type": "text", "text": value[:2000]}


def stats(*items: tuple[str, str] | tuple[str, str, str]) -> dict[str, Any]:
    """``stats(("Files", "42"), ("Errors", "0", "since noon"))``"""
    out = []
    for item in items[:8]:
        stat = {"type": "stat", "label": item[0][:60], "value": item[1][:40]}
        if len(item) > 2:
            stat["hint"] = item[2][:120]
        out.append(stat)
    return {"type": "stats", "items": out}


def list_(*items: dict[str, Any]) -> dict[str, Any]:
    return {"type": "list", "items": list(items)[:50]}


def item(title: str, subtitle: str | None = None, *, href: str | None = None, track_id: str | None = None,
         badge: str | None = None) -> dict[str, Any]:  # fmt: skip
    return {k: v for k, v in {"title": title[:120], "subtitle": subtitle, "href": href, "track_id": track_id,
                              "badge": badge}.items() if v is not None}  # fmt: skip


def table(columns: list[str], rows: list[list[str]]) -> dict[str, Any]:
    return {"type": "table", "columns": columns[:8], "rows": [[str(c)[:200] for c in r[:8]] for r in rows[:100]]}


def tracks(*track_ids: str) -> dict[str, Any]:
    return {"type": "tracks", "track_ids": list(track_ids)[:100]}


def badge(value: str, tone: Tone = "neutral") -> dict[str, Any]:
    return {"type": "badge", "text": value[:30], "tone": tone}


def link(value: str, href: str) -> dict[str, Any]:
    return {"type": "link", "text": value[:120], "href": _href(href)}


def button(value: str, action: str) -> dict[str, Any]:
    return {"type": "button", "text": value[:60], "action": action}


def divider() -> dict[str, Any]:
    return {"type": "divider"}


def chips(*items: str | tuple[str, str]) -> dict[str, Any]:
    """``chips("FLAC", ("Jazz", "/genres/jazz"))``: short labels, each optionally a link."""
    out = []
    for chip in items[:20]:
        label, href = (chip, None) if isinstance(chip, str) else chip
        out.append({"text": label[:40]} | ({"href": _href(href)} if href else {}))
    return {"type": "chips", "items": out}


def properties(*items: tuple[str, str] | tuple[str, str, str]) -> dict[str, Any]:
    """``properties(("Pressing", "1959, Columbia"), ("Label", "Columbia", "https://example.org"))``: labels and
    values, each value optionally a link."""
    out = []
    for prop in items[:30]:
        entry = {"label": prop[0][:60], "value": prop[1][:300]}
        if len(prop) > 2:
            entry["href"] = _href(prop[2])
        out.append(entry)
    return {"type": "properties", "items": out}


def progress(label: str, value: float, maximum: float = 100, *, hint: str | None = None) -> dict[str, Any]:
    """``progress("Scanned", 42, 100, hint="42 of 100 folders")``"""
    if value < 0 or maximum <= 0:
        raise ValueError("progress needs a value of at least 0 and a maximum above 0")
    out: dict[str, Any] = {"type": "progress", "label": label[:80], "value": value, "max": maximum}
    if hint:
        out["hint"] = hint[:120]
    return out


def callout(value: str, tone: Tone = "neutral", *, title: str | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"type": "callout", "tone": tone, "text": value[:1000]}
    if title:
        out["title"] = title[:100]
    return out


def albums(*album_ids: str) -> dict[str, Any]:
    """Sonara's own album cards."""
    return {"type": "albums", "album_ids": list(album_ids)[:50]}


def artists(*artist_ids: str) -> dict[str, Any]:
    """Sonara's own artist cards."""
    return {"type": "artists", "artist_ids": list(artist_ids)[:50]}


def input_(action: str, button: str, *, placeholder: str = "", value: str | None = None) -> dict[str, Any]:
    """A text field and a button: runs the page action ``action`` with what was typed as ``value``."""
    out: dict[str, Any] = {"type": "input", "action": action, "placeholder": placeholder[:80], "button": button[:40]}
    if value is not None:
        out["value"] = value[:500]
    return out


def columns(*cols: list[dict[str, Any]]) -> dict[str, Any]:
    """``columns([heading("Left")], [text("Right")])``: two or three columns, stacked on narrow screens."""
    if not 2 <= len(cols) <= 3:
        raise ValueError("columns: two or three")
    if any(block.get("type") == "columns" for col in cols for block in col):
        raise ValueError("columns can't contain columns")
    if sum(len(col) for col in cols) > 60:
        raise ValueError("at most 60 blocks in columns")
    return {"type": "columns", "columns": [list(col) for col in cols]}


def marker(position_ms: int, label: str, kind: MarkerKind = "chapter") -> dict[str, Any]:
    """A mark on the seek bar (``chapter``, ``cue`` or ``highlight``)."""
    if position_ms < 0:
        raise ValueError("position_ms: at least 0")
    return {"position_ms": int(position_ms), "label": label[:60], "kind": kind}


def range_(start_ms: int, end_ms: int, label: str, tone: Tone = "neutral") -> dict[str, Any]:
    """A highlighted stretch of the seek bar."""
    if start_ms < 0 or end_ms < start_ms:
        raise ValueError("a range starts at 0 or later and doesn't end before it starts")
    return {"start_ms": int(start_ms), "end_ms": int(end_ms), "label": label[:60], "tone": tone}


def markers(marks: Iterable[dict[str, Any]] = (), ranges: Iterable[dict[str, Any]] = ()) -> dict[str, Any]:
    """The answer to a seek bar marker request (``GET /sonara/v1/ui<source>?track_id=…``): up to 100 marks and
    50 ranges. ``markers([marker(61000, "Verse 2")], [range_(0, 4200, "Silence", "warning")])``"""
    return {"markers": list(marks)[:100], "ranges": list(ranges)[:50]}


def result(message: str, *blocks: dict[str, Any]) -> dict[str, Any]:
    """An action's answer."""
    return {"message": message[:300], "blocks": list(blocks)}
