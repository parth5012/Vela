"""Generate the bundled Google Workspace plugin manifest JSON from backend tools and registry."""

from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent


def generate_seed_manifest(output_path: Path | None = None) -> Path:
    if str(BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(BACKEND_DIR))
    from agent.registry import AGENT_PROMPTS, AGENT_REGISTRY
    from plugins.registry import GWORKSPACE_AGENT_ID, build_gworkspace_bundle
    from tools import tools_list

    agent_config = AGENT_REGISTRY.get(GWORKSPACE_AGENT_ID)
    if agent_config is None:
        msg = f"Agent '{GWORKSPACE_AGENT_ID}' is missing from AGENT_REGISTRY"
        raise ValueError(msg)

    manifest = build_gworkspace_bundle(
        tool_instances=tools_list,
        agent_config=agent_config,
        prompts=AGENT_PROMPTS,
    )
    target = output_path or (BACKEND_DIR / "plugins" / "bundled_gworkspace.json")
    target.write_text(
        json.dumps(manifest.model_dump(by_alias=True), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return target


if __name__ == "__main__":
    written = generate_seed_manifest()
    print(f"Wrote {written}")
