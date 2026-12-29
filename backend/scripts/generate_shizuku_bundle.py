"""Generate the bundled Shizuku plugin manifest JSON from backend tools and allowlist."""

from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent


def generate_shizuku_bundle(output_path: Path | None = None) -> Path:
    if str(BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(BACKEND_DIR))
    from plugins.registry import SHIZUKU_TOOL_NAMES, build_shizuku_bundle
    from tools import tools_list

    manifest = build_shizuku_bundle(tool_instances=tools_list)
    if tuple(entry.name for entry in manifest.tools) != SHIZUKU_TOOL_NAMES:
        msg = "Generated Shizuku manifest does not match exact 8-entry SHIZUKU_TOOL_NAMES parity"
        raise ValueError(msg)
    target = output_path or (BACKEND_DIR / "plugins" / "bundled_shizuku.json")
    target.write_text(
        json.dumps(manifest.model_dump(by_alias=True), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return target


if __name__ == "__main__":
    written = generate_shizuku_bundle()
    print(f"Wrote {written}")
