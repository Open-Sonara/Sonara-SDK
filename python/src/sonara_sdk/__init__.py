"""Sonara SDK for Python.

* :class:`SonaraClient` — the REST API with an API key (or a module's service key), with typed errors; helpers for
  library scans, files for the Inbox, analysis results and version type suggestions too.
* :func:`events` — server-sent events (``/api/v1/events``) as an iterator, resuming with ``since``.
* :func:`socket_events` and :class:`SonaraSocket` — the real-time WebSocket (``/api/v1/ws``), standard library only.
* :class:`Module` — everything a module service needs: request signature checks (activation included), hooks,
  health, UI pages, actions, provider and recognition operations, workflow actions and triggers, and a
  dependency-free HTTP server.
* :mod:`sonara_sdk.automation` — Sonara Flow: workflow actions a module handles and triggers it fires
  (:meth:`Module.automation_action`, :meth:`Module.automation_trigger`, :meth:`Module.fire`).
* :mod:`sonara_sdk.storage` — storage adapters: Sonara keeps media on a module's storage service
  (:meth:`Module.storage_provider`; signed calls, ranged reads, verified uploads).
* :mod:`sonara_sdk.blend` — Sonara Blend: what a module adds to Blends (:meth:`Module.blend_extension`; compatibility,
  strategies, rules, voting, statistics, challenges, covers and taste profiles), the requests and answers, and how
  Sonara checks an answer.
* :mod:`sonara_sdk.insights` — Sonara Insights: what a module adds to Insights (:meth:`Module.insights_extension`; numbers
  per day, labels for recordings, widgets, reports, storage charges and file formats), the requests and answers, and how
  Sonara checks an answer.
* :mod:`sonara_sdk.versions` — recording versions: the manifest's ``version_types`` and suggesting version types for
  tracks (:meth:`SonaraClient.set_version_types`; ``versions:write``).
* :mod:`sonara_sdk.ui` — the declarative interface blocks.
* :mod:`sonara_sdk.manifest` — building and checking manifests.
* :mod:`sonara_sdk.testing` — a mock Sonara server (REST, server-sent events, WebSocket) and helpers to call a module
  as Sonara would.
* :mod:`sonara_sdk.log` — JSON logging for module containers.
* :mod:`sonara_sdk.registry` — checksums, signing keys and index entries for module directories
  (``python -m sonara_sdk.registry --help``; signing needs ``pip install sonara-sdk[registry]``).
"""

from sonara_sdk.automation import ActionError, ActionRequest, ActionResult, AutomationContext
from sonara_sdk.blend import BlendRequest
from sonara_sdk.client import SonaraAPIError, SonaraClient, events
from sonara_sdk.insights import InsightsRequest
from sonara_sdk.manifest import Manifest
from sonara_sdk.module import HookEvent, Module, NotFound, sign, verify
from sonara_sdk.socket import ConnectionClosed, SonaraSocket, WebSocketError, socket_events
from sonara_sdk.storage import (
    AccessDenied,
    ListPage,
    ObjectNotFound,
    ProviderUnavailable,
    StorageError,
    StorageObject,
    UploadStream,
)

__all__ = ["AccessDenied", "ActionError", "ActionRequest", "ActionResult", "AutomationContext", "BlendRequest",
           "ConnectionClosed", "HookEvent", "InsightsRequest", "ListPage", "Manifest", "Module", "NotFound",
           "ObjectNotFound", "ProviderUnavailable", "SonaraAPIError", "SonaraClient", "SonaraSocket", "StorageError",
           "StorageObject", "UploadStream", "WebSocketError", "events", "sign", "socket_events", "verify"]  # fmt: skip
__version__ = "1.1.0"
API_VERSION = "1"
