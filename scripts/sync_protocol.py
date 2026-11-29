"""Copy the current module protocol description from Open-Sonara/Sonara into protocol/.

    python scripts/sync_protocol.py [--ref main]
    python scripts/sync_protocol.py --file ../Sonara/docs/module-protocol-v1.json   # a local checkout

Sonara generates docs/module-protocol-v1.json from its own code. After syncing, run both SDKs' tests: anything
that fails is what the SDKs need to catch up on.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
URL = "https://raw.githubusercontent.com/Open-Sonara/Sonara/{ref}/docs/module-protocol-v1.json"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--ref", default="main", help="branch, tag or commit of Open-Sonara/Sonara")
    parser.add_argument("--file", type=Path, help="read a local copy (a Sonara checkout's docs/) instead")
    args = parser.parse_args()
    if args.file is not None:
        url = str(args.file)
        raw = args.file.read_bytes()
    else:
        url = URL.format(ref=args.ref)
        with urllib.request.urlopen(url, timeout=30) as response:
            raw = response.read()
    data = json.loads(raw)
    if data.get("protocol_version") != "1":
        print(f"unexpected protocol version {data.get('protocol_version')!r}", file=sys.stderr)
        return 1
    target = ROOT / "protocol" / "module-protocol-v1.json"
    before = target.read_bytes() if target.exists() else b""
    target.write_bytes(raw)
    print("unchanged" if before == raw else f"updated {target.relative_to(ROOT)} from {url}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
