"""Generate the bundled personas plugin manifest JSON from backend registry."""

from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent


def generate_seed_manifest(output_path: Path | None = None) -> Path:
    if str(BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(BACKEND_DIR))
    from agent.registry import AGENT_PROMPTS, AGENT_REGISTRY
    from plugins.registry import build_personas_bundle

    manifest = build_personas_bundle(
        agents=AGENT_REGISTRY.list_agents(),
        prompts=AGENT_PROMPTS,
    )
    target = output_path or (BACKEND_DIR / "plugins" / "bundled_personas.json")
    target.write_text(
        json.dumps(manifest.model_dump(by_alias=True), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return target


if __name__ == "__main__":
    written = generate_seed_manifest()
    print(f"Wrote {written}")
