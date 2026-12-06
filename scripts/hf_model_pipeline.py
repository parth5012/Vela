#!/usr/bin/env python3
"""Idempotent HuggingFace model mirroring, manifest, and verification pipeline.

Implements the HF-05 upload & manifest pipeline and HF-03 repository conventions
for `parth5012/vela-models`:
- Validates catalog entries, model IDs, licenses, formats, and HF-01 size guards
  (>1 GiB requires explicit approval; >3 GiB fails closed; >10 GiB repo cap).
- Verifies upstream metadata (or downloads binaries with cached SHA-256 checks
  and GGUF/cact header verification).
- Stages per-model cards, license/notice files, metadata.json, root README.md,
  SHA256SUMS, and manifest.json in a clean staging tree.
- Supports `--dry-run` (no HF writes) and `--publish` (idempotent upload via
  `huggingface_hub`, merging partial updates with existing remote catalog state,
  skipping already-matching LFS objects, and running the two-commit immutable
  revision + semver tag workflow).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CATALOG_PATH = ROOT / "scripts" / "hf_models_catalog.json"
DEFAULT_STAGE_DIR = ROOT / ".tmp" / "hf-repo-stage"
DEFAULT_CACHE_DIR = ROOT / ".tmp" / "hf-cache"
APACHE_2_LICENSE_PATH = ROOT / "scripts" / "licenses" / "Apache-2.0.txt"
LLAMA_32_LICENSE_PATH = ROOT / "scripts" / "licenses" / "Llama-3.2-LICENSE.txt"
LLAMA_32_USE_POLICY_PATH = ROOT / "scripts" / "licenses" / "Llama-3.2-USE_POLICY.txt"

GIB = 1024 * 1024 * 1024
MANUAL_APPROVAL_BYTES = 1 * GIB
MAX_ARTIFACT_BYTES = 3 * GIB
SOFT_REPO_CAP_BYTES = 10 * GIB

MODEL_ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
COMMIT_SHA_RE = re.compile(r"^[a-f0-9]{40}$")
SEMVER_TAG_RE = re.compile(r"^v\d+\.\d+\.\d+$")

ALLOWED_LICENSES = frozenset({"Apache-2.0", "MIT", "llama3.2"})
ALLOWED_LEGAL_FILENAMES = frozenset({"LICENSE", "NOTICE", "USE_POLICY"})
HF_HTTPS_PREFIX = "https://huggingface.co/"

FORMAT_EXTENSIONS = {
    "gguf": ".gguf",
    "cact": ".cact",
    "litertlm": ".litertlm",
    "task": ".task",
}

APACHE_2_HEADER = """Apache License
Version 2.0, January 2004
http://www.apache.org/licenses/

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
"""

LLAMA_32_NOTICE = (
    "Llama 3.2 is licensed under the Llama 3.2 Community License, "
    "Copyright \u00a9 Meta Platforms, Inc. All Rights Reserved.\n"
)

LLAMA_32_LICENSE_REF = (
    "Llama 3.2 Community License Agreement\n"
    "Official text: https://www.llama.com/llama3_2/license/\n"
    "Upstream card: https://huggingface.co/meta-llama/Llama-3.2-1B-Instruct/blob/main/LICENSE.txt\n"
)

LLAMA_32_USE_POLICY_REF = (
    "Llama 3.2 Acceptable Use Policy\n"
    "Official policy: https://www.llama.com/llama3_2/use-policy/\n"
    "Upstream card: https://huggingface.co/meta-llama/Llama-3.2-1B-Instruct/blob/main/USE_POLICY.md\n"
)


class PipelineError(RuntimeError):
    """Fail-closed validation or pipeline execution error."""


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Stops on 301/302/307/308 so HF X-Linked-ETag/Size headers stay readable."""

    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        return None


def load_catalog(catalog_path: Path = DEFAULT_CATALOG_PATH) -> dict[str, Any]:
    """Load and validate the model catalog JSON."""
    data = json.loads(catalog_path.read_text(encoding="utf-8"))
    if data.get("schemaVersion") != 1:
        raise PipelineError(f"Unsupported catalog schemaVersion: {data.get('schemaVersion')}")
    models = data.get("models")
    if not isinstance(models, list) or not models:
        raise PipelineError("Catalog must define a non-empty 'models' list")

    seen_ids: set[str] = set()
    seen_names: set[str] = set()
    for entry in models:
        validate_catalog_entry(entry)
        if entry["modelId"] in seen_ids:
            raise PipelineError(f"Duplicate modelId in catalog: {entry['modelId']}")
        if entry["name"] in seen_names:
            raise PipelineError(f"Duplicate name in catalog: {entry['name']}")
        seen_ids.add(entry["modelId"])
        seen_names.add(entry["name"])
    return data


def validate_catalog_entry(entry: dict[str, Any]) -> None:
    """Validate one catalog or manifest entry against HF-01 / HF-03 invariants."""
    model_id = entry.get("modelId", "")
    if not isinstance(model_id, str) or not (1 <= len(model_id) <= 64) or not MODEL_ID_RE.match(model_id):
        raise PipelineError(f"Invalid modelId slug: {model_id!r}")

    fmt = entry.get("format", "")
    if fmt not in FORMAT_EXTENSIONS:
        raise PipelineError(f"{model_id}: unsupported format {fmt!r}")

    filename = entry.get("filename", "")
    if not isinstance(filename, str) or "/" in filename or "\\" in filename or ".." in filename:
        raise PipelineError(f"{model_id}: invalid basename filename {filename!r}")
    if not filename.lower().endswith(FORMAT_EXTENSIONS[fmt]):
        raise PipelineError(f"{model_id}: filename {filename!r} does not match format {fmt!r}")

    size_bytes = entry.get("sizeBytes")
    if not isinstance(size_bytes, int) or size_bytes <= 0:
        raise PipelineError(f"{model_id}: invalid sizeBytes {size_bytes!r}")
    if size_bytes > MAX_ARTIFACT_BYTES:
        raise PipelineError(
            f"{model_id}: sizeBytes={size_bytes} exceeds hard per-artifact cap ({MAX_ARTIFACT_BYTES})"
        )

    sha256 = entry.get("sha256", "")
    if not isinstance(sha256, str) or not SHA256_RE.match(sha256):
        raise PipelineError(f"{model_id}: invalid sha256 {sha256!r}")

    upstream_commit = entry.get("upstreamCommit", "")
    if not isinstance(upstream_commit, str) or not COMMIT_SHA_RE.match(upstream_commit):
        raise PipelineError(f"{model_id}: invalid upstreamCommit {upstream_commit!r}")

    upstream_url = entry.get("upstreamUrl", "")
    if not isinstance(upstream_url, str) or not upstream_url.startswith(HF_HTTPS_PREFIX):
        raise PipelineError(f"{model_id}: invalid upstreamUrl {upstream_url!r}")

    fallback_url = entry.get("legacyFallbackUrl")
    if fallback_url is not None and (not isinstance(fallback_url, str) or not fallback_url.startswith(HF_HTTPS_PREFIX)):
        raise PipelineError(f"{model_id}: invalid legacyFallbackUrl {fallback_url!r}")

    lic = entry.get("license", "")
    if lic not in ALLOWED_LICENSES:
        raise PipelineError(f"{model_id}: unsupported license {lic!r}")

    license_files = entry.get("licenseFiles")
    if license_files is not None:
        if not isinstance(license_files, dict):
            raise PipelineError(f"{model_id}: licenseFiles must be an object")
        for target_name, url in license_files.items():
            if target_name not in ALLOWED_LEGAL_FILENAMES:
                raise PipelineError(f"{model_id}: disallowed legal filename {target_name!r}")
            if not isinstance(url, str) or not url.startswith(HF_HTTPS_PREFIX):
                raise PipelineError(f"{model_id}: invalid legal file URL {url!r}")

    if entry.get("attributionRequired") and not (entry.get("attributionText") or "").strip():
        raise PipelineError(f"{model_id}: attributionRequired=true requires non-empty attributionText")

    for text_field in ("name", "description"):
        val = entry.get(text_field)
        if not isinstance(val, str) or not val.strip():
            raise PipelineError(f"{model_id}: {text_field} must be a non-empty string")

    for floor_field in ("minRamGb", "minStorageGb", "recommendedRamGb"):
        val = entry.get(floor_field)
        if isinstance(val, bool) or not isinstance(val, (int, float)) or val <= 0:
            raise PipelineError(f"{model_id}: {floor_field} must be a positive number, got {val!r}")

    if float(entry["recommendedRamGb"]) < float(entry["minRamGb"]):
        raise PipelineError(
            f"{model_id}: recommendedRamGb ({entry['recommendedRamGb']}) < minRamGb ({entry['minRamGb']})"
        )


def select_models(catalog: dict[str, Any], model_ids: list[str] | None, select_all: bool) -> list[dict[str, Any]]:
    """Select target models by ID or `--all`, enforcing soft repo cap across selection."""
    models = catalog["models"]
    if select_all or not model_ids:
        selected = list(models)
    else:
        by_id = {m["modelId"]: m for m in models}
        missing = [mid for mid in model_ids if mid not in by_id]
        if missing:
            raise PipelineError(f"Unknown modelId(s): {', '.join(missing)}")
        selected = [by_id[mid] for mid in model_ids]

    total_bytes = sum(m["sizeBytes"] for m in selected)
    repo_cap = int(catalog.get("softRepoCapBytes", SOFT_REPO_CAP_BYTES))
    if total_bytes > repo_cap:
        raise PipelineError(f"Selected models sum to {total_bytes} bytes, exceeding soft repo cap {repo_cap}")
    return selected


def enforce_size_approval(selected: list[dict[str, Any]], approve_large: bool) -> None:
    """Block artifacts > 1 GiB unless `--approve-large` is explicitly passed."""
    oversized = [m for m in selected if m["sizeBytes"] > MANUAL_APPROVAL_BYTES]
    if oversized and not approve_large:
        names = ", ".join(f"{m['modelId']} ({m['sizeBytes'] / GIB:.2f} GiB)" for m in oversized)
        raise PipelineError(
            f"Manual approval required for artifacts > 1 GiB (pass --approve-large): {names}"
        )


def compute_sha256(file_path: Path) -> tuple[str, int]:
    """Stream-compute SHA-256 and byte length of a local file."""
    hasher = hashlib.sha256()
    total = 0
    with file_path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            hasher.update(chunk)
            total += len(chunk)
    return hasher.hexdigest(), total


def verify_artifact_header(file_path: Path, fmt: str) -> None:
    """Verify binary magic header for local artifact files."""
    with file_path.open("rb") as fh:
        header = fh.read(16)
    if fmt == "gguf" and not header.startswith(b"GGUF"):
        raise PipelineError(f"{file_path.name}: invalid GGUF magic header (got {header[:4]!r})")
    if fmt == "cact" and len(header) < 8:
        raise PipelineError(f"{file_path.name}: invalid or truncated .cact artifact")


def probe_remote_artifact(url: str, timeout: int = 15) -> dict[str, Any]:
    """Probe an HF resolve URL with HEAD (no body) and inspect LFS headers."""
    if not url.startswith(HF_HTTPS_PREFIX):
        raise PipelineError(f"Refusing non-HuggingFace URL: {url!r}")
    opener = urllib.request.build_opener(_NoRedirectHandler())
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "vela-hf-pipeline/1.0"})
    try:
        with opener.open(req, timeout=timeout) as resp:
            headers = {k.lower(): v for k, v in resp.headers.items()}
            status = resp.status
    except urllib.error.HTTPError as exc:
        if exc.code not in (301, 302, 303, 307, 308):
            raise PipelineError(f"Upstream probe failed for {url}: HTTP {exc.code}") from exc
        headers = {k.lower(): v for k, v in exc.headers.items()}
        status = exc.code

    etag = (headers.get("x-linked-etag") or headers.get("etag") or "").strip('"')
    size_hdr = headers.get("x-linked-size") or headers.get("content-length")
    return {
        "status": status,
        "sizeBytes": int(size_hdr) if size_hdr and size_hdr.isdigit() else None,
        "etag": etag,
    }


def download_with_cache(url: str, dest: Path, expected_sha256: str, expected_size: int) -> Path:
    """Download an upstream file idempotently into cache, skipping if already valid."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file():
        digest, size = compute_sha256(dest)
        if digest == expected_sha256 and size == expected_size:
            return dest

    if not url.startswith(HF_HTTPS_PREFIX):
        raise PipelineError(f"Refusing non-HuggingFace download URL: {url!r}")

    tmp_dest = dest.with_suffix(dest.suffix + ".part")
    hasher = hashlib.sha256()
    downloaded = 0
    req = urllib.request.Request(url, headers={"User-Agent": "vela-hf-pipeline/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp, tmp_dest.open("wb") as out:
        while chunk := resp.read(1024 * 1024):
            out.write(chunk)
            hasher.update(chunk)
            downloaded += len(chunk)

    digest = hasher.hexdigest()
    if downloaded != expected_size or digest != expected_sha256:
        tmp_dest.unlink(missing_ok=True)
        raise PipelineError(
            f"Checksum/size mismatch for {url}: expected ({expected_size}, {expected_sha256}), "
            f"got ({downloaded}, {digest})"
        )
    tmp_dest.replace(dest)
    return dest


def _fetch_text_best_effort(url: str, timeout: int = 15) -> str | None:
    if not url.startswith(HF_HTTPS_PREFIX):
        raise PipelineError(f"Refusing non-HuggingFace legal URL: {url!r}")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "vela-hf-pipeline/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError):
        return None


def materialize_legal_files(
    model: dict[str, Any],
    model_dir: Path,
    fetch_remote_licenses: bool,
    strict_remote_licenses: bool = False,
) -> dict[str, str]:
    """Write LICENSE and conditional NOTICE/USE_POLICY files into `model_dir`."""
    written: dict[str, str] = {}
    license_sources: dict[str, str] = model.get("licenseFiles") or {}

    for target_name, url in license_sources.items():
        if target_name not in ALLOWED_LEGAL_FILENAMES:
            raise PipelineError(f"{model['modelId']}: disallowed legal file {target_name!r}")
        text = _fetch_text_best_effort(url) if fetch_remote_licenses else None
        if text is None and strict_remote_licenses:
            raise PipelineError(f"{model['modelId']}: failed to fetch required legal file {target_name} from {url}")
        if text:
            (model_dir / target_name).write_text(text, encoding="utf-8")
            written[target_name] = text

    if "LICENSE" not in written:
        lic = model["license"]
        if lic == "Apache-2.0" and APACHE_2_LICENSE_PATH.is_file():
            content = APACHE_2_LICENSE_PATH.read_text(encoding="utf-8")
        elif lic == "llama3.2" and LLAMA_32_LICENSE_PATH.is_file():
            content = LLAMA_32_LICENSE_PATH.read_text(encoding="utf-8")
        elif strict_remote_licenses:
            raise PipelineError(
                f"{model['modelId']}: --publish requires complete LICENSE text (placeholder fallback forbidden)"
            )
        elif lic == "llama3.2":
            content = LLAMA_32_LICENSE_REF
        elif lic == "MIT":
            content = f"MIT License\n\nUpstream repository: https://huggingface.co/{model['baseModel']}\n"
        elif lic == "Apache-2.0":
            content = f"{APACHE_2_HEADER}\nUpstream repository: https://huggingface.co/{model['baseModel']}\n"
        else:
            raise PipelineError(f"{model['modelId']}: unsupported license {lic!r}")
        (model_dir / "LICENSE").write_text(content, encoding="utf-8")
        written["LICENSE"] = content

    if model["license"] == "llama3.2":
        if "NOTICE" not in written:
            (model_dir / "NOTICE").write_text(LLAMA_32_NOTICE, encoding="utf-8")
            written["NOTICE"] = LLAMA_32_NOTICE
        if "USE_POLICY" not in written:
            if LLAMA_32_USE_POLICY_PATH.is_file():
                use_policy = LLAMA_32_USE_POLICY_PATH.read_text(encoding="utf-8")
            elif strict_remote_licenses:
                raise PipelineError(
                    f"{model['modelId']}: --publish requires complete USE_POLICY text (placeholder fallback forbidden)"
                )
            else:
                use_policy = LLAMA_32_USE_POLICY_REF
            (model_dir / "USE_POLICY").write_text(use_policy, encoding="utf-8")
            written["USE_POLICY"] = use_policy

    return written


def render_model_card(model: dict[str, Any], has_notice: bool = False) -> str:
    """Render a per-model HuggingFace README.md card matching HF-03 conventions."""
    hf_license = "apache-2.0" if model["license"] == "Apache-2.0" else model["license"].lower()
    attribution_line = f"\n**{model['attributionText']}.**\n" if model.get("attributionRequired") else ""
    extra_legal = ""
    if model["license"] == "llama3.2":
        extra_legal = "- [`USE_POLICY`](./USE_POLICY)\n- [`NOTICE`](./NOTICE) (\"Built with Llama\")\n"
    elif has_notice:
        extra_legal = "- [`NOTICE`](./NOTICE)\n"

    return (
        f"---\n"
        f"license: {hf_license}\n"
        f"base_model:\n"
        f"  - {model['baseModel']}\n"
        f"tags:\n"
        f"  - vela\n"
        f"  - on-device\n"
        f"  - {model['format']}\n"
        f"  - text-generation\n"
        f"---\n\n"
        f"# {model['name']} — Vela Mirror\n"
        f"{attribution_line}\n"
        f"Verbatim mirror of [`{model['upstreamRepo']}`](https://huggingface.co/{model['upstreamRepo']}) "
        f"for Vela on-device inference.\n\n"
        f"## Provenance\n\n"
        f"| Field | Value |\n"
        f"|---|---|\n"
        f"| **Vela Model ID** | `{model['modelId']}` |\n"
        f"| **Upstream Repo** | [`{model['upstreamRepo']}`](https://huggingface.co/{model['upstreamRepo']}) |\n"
        f"| **Base Model** | [`{model['baseModel']}`](https://huggingface.co/{model['baseModel']}) |\n"
        f"| **Upstream Commit SHA** | `{model['upstreamCommit']}` |\n"
        f"| **Converter / Quantizer** | {model['converter']} |\n"
        f"| **Format** | `{model['format']}` |\n"
        f"| **Filename** | `{model['filename']}` |\n"
        f"| **Byte Size** | `{model['sizeBytes']}` ({model['sizeLabel']}) |\n"
        f"| **SHA-256** | `{model['sha256']}` |\n\n"
        f"## License & Attribution\n\n"
        f"- [`LICENSE`](./LICENSE) ({model['license']})\n"
        f"{extra_legal}"
    )


def render_root_readme(repo: str, models: list[dict[str, Any]]) -> str:
    """Render the root HuggingFace model card README.md."""
    rows = "\n".join(
        f"| `{m['modelId']}` | {m['name']} | `{m['format']}` | `{m['quantization'] or '—'}` | "
        f"{m['license']} | {m.get('attributionText') or 'None'} | [`models/{m['modelId']}/`](./models/{m['modelId']}/) |"
        for m in models
    )
    return (
        "---\n"
        "license: other\n"
        "license_name: mixed-osi-and-llama3.2\n"
        "tags:\n"
        "  - vela\n"
        "  - on-device\n"
        "  - android\n"
        "  - gguf\n"
        "  - cactus\n"
        "gated: false\n"
        "---\n\n"
        f"# Vela On-Device Models (`{repo}`)\n\n"
        "Consolidated, immutable mirror of verified pre-quantized on-device models for Vela.\n\n"
        "## Catalog\n\n"
        "Machine-readable catalog: [`manifest.json`](./manifest.json) | "
        "Checksums: [`SHA256SUMS`](./SHA256SUMS)\n\n"
        "| Model ID | Display Name | Format | Quant | License | Attribution | Directory |\n"
        "|---|---|---|---|---|---|---|\n"
        f"{rows}\n"
    )


def _manifest_entry_from_model(repo: str, model: dict[str, Any], revision: str) -> dict[str, Any]:
    return {
        "modelId": model["modelId"],
        "name": model["name"],
        "description": model["description"],
        "filename": model["filename"],
        "format": model["format"],
        "quantization": model["quantization"],
        "sizeBytes": model["sizeBytes"],
        "sizeLabel": model["sizeLabel"],
        "sha256": model["sha256"],
        "contextSize": model["contextSize"],
        "minRamGb": model["minRamGb"],
        "minStorageGb": model["minStorageGb"],
        "recommendedRamGb": model["recommendedRamGb"],
        "license": model["license"],
        "attributionRequired": model["attributionRequired"],
        "attributionText": model["attributionText"],
        "upstreamRepo": model["upstreamRepo"],
        "upstreamCommit": model["upstreamCommit"],
        "upstreamUrl": model["upstreamUrl"],
        "revision": revision,
        "downloadUrl": f"{HF_HTTPS_PREFIX}{repo}/resolve/{revision}/models/{model['modelId']}/{model['filename']}",
        "legacyFallbackUrl": model["legacyFallbackUrl"],
        "deprecated": bool(model.get("deprecated", False)),
        "deprecatedAt": model.get("deprecatedAt"),
        "replacedBy": model.get("replacedBy"),
    }


def build_manifest(
    catalog: dict[str, Any],
    models: list[dict[str, Any]],
    tag: str,
    revision: str,
    generated_at: str | None = None,
    existing_manifest: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build manifest.json v1, preserving existing entries for non-updated models."""
    if not SEMVER_TAG_RE.match(tag):
        raise PipelineError(f"Tag must match vX.Y.Z, got {tag!r}")
    if not (COMMIT_SHA_RE.match(revision) or SEMVER_TAG_RE.match(revision)):
        raise PipelineError(f"Manifest revision must be a 40-char commit SHA or semver tag, got {revision!r}")

    repo = catalog["repo"]
    timestamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    merged_by_id: dict[str, dict[str, Any]] = {}
    if existing_manifest:
        for prior in existing_manifest.get("models") or []:
            merged_by_id[prior["modelId"]] = dict(prior)

    for model in models:
        merged_by_id[model["modelId"]] = _manifest_entry_from_model(repo, model, revision)

    ordered_ids = [m["modelId"] for m in catalog["models"] if m["modelId"] in merged_by_id]
    extra_ids = [mid for mid in merged_by_id if mid not in ordered_ids]
    entries = [merged_by_id[mid] for mid in ordered_ids + extra_ids]

    manifest = {
        "version": 1,
        "repo": repo,
        "tag": tag,
        "generatedAt": timestamp,
        "models": entries,
    }
    validate_manifest(manifest)
    return manifest


def validate_manifest(manifest: dict[str, Any]) -> None:
    """Fail-closed validation of manifest.json v1 matching HF-03 / HF-06 contract."""
    if manifest.get("version") != 1:
        raise PipelineError(f"manifest.version must be 1, got {manifest.get('version')!r}")
    repo = manifest.get("repo", "")
    if repo != "parth5012/vela-models":
        raise PipelineError(f"Unexpected manifest.repo: {repo!r}")
    tag = manifest.get("tag", "")
    if not SEMVER_TAG_RE.match(tag):
        raise PipelineError(f"Invalid manifest.tag: {tag!r}")

    models = manifest.get("models")
    if not isinstance(models, list) or not models:
        raise PipelineError("manifest.models must be a non-empty list")

    seen_ids: set[str] = set()
    seen_names: set[str] = set()
    for item in models:
        validate_catalog_entry(item)
        mid = item["modelId"]
        name = item["name"]
        if mid in seen_ids or name in seen_names:
            raise PipelineError(f"Duplicate modelId or name in manifest: {mid} / {name}")
        seen_ids.add(mid)
        seen_names.add(name)

        revision = item.get("revision", "")
        if not isinstance(revision, str) or not (COMMIT_SHA_RE.match(revision) or SEMVER_TAG_RE.match(revision)):
            raise PipelineError(f"{mid}: invalid manifest revision {revision!r}")

        expected_url = f"{HF_HTTPS_PREFIX}{repo}/resolve/{revision}/models/{mid}/{item['filename']}"
        url = item.get("downloadUrl", "")
        if url != expected_url:
            raise PipelineError(f"{mid}: downloadUrl {url!r} must equal pinned URL {expected_url!r}")


def merge_sha256sums(existing_text: str | None, staged_lines: list[str], updated_model_ids: set[str]) -> str:
    """Merge staged `SHA256SUMS` lines with existing remote lines, keeping retained files."""
    del updated_model_ids  # Retained remote files under updated modelIds keep their checksums.
    merged: dict[str, str] = {}
    if existing_text:
        for raw in existing_text.splitlines():
            line = raw.strip()
            if not line or "  " not in line:
                continue
            digest, rel = line.split("  ", 1)
            merged[rel] = f"{digest}  {rel}"

    for line in staged_lines:
        digest, rel = line.split("  ", 1)
        merged[rel] = f"{digest}  {rel}"

    return "\n".join(merged[rel] for rel in sorted(merged)) + "\n"


def _clear_stage_dir(stage_dir: Path) -> None:
    resolved = stage_dir.resolve()
    allowed_roots = (
        (ROOT / ".tmp").resolve(),
        Path(tempfile.gettempdir()).resolve(),
    )
    if not any(resolved != base and resolved.is_relative_to(base) for base in allowed_roots):
        raise PipelineError(
            f"Refusing to clear stage_dir outside .tmp or system temp directory: {resolved}"
        )
    if resolved.exists():
        shutil.rmtree(resolved)
    resolved.mkdir(parents=True, exist_ok=True)


def stage_repository(
    catalog: dict[str, Any],
    selected: list[dict[str, Any]],
    stage_dir: Path,
    cache_dir: Path,
    tag: str,
    revision: str,
    fetch_weights: bool,
    verify_upstream: bool,
    fetch_remote_licenses: bool,
    strict_remote_licenses: bool = False,
) -> dict[str, Any]:
    """Stage model cards, legal files, metadata, SHA256SUMS, and manifest.json cleanly."""
    _clear_stage_dir(stage_dir)
    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    sha_lines: list[str] = []

    for model in selected:
        model_dir = stage_dir / "models" / model["modelId"]
        model_dir.mkdir(parents=True, exist_ok=True)

        if verify_upstream:
            probe = probe_remote_artifact(model["upstreamUrl"])
            if probe["sizeBytes"] is None or probe["sizeBytes"] != model["sizeBytes"]:
                raise PipelineError(
                    f"{model['modelId']}: upstream size {probe['sizeBytes']} != catalog {model['sizeBytes']}"
                )
            if not SHA256_RE.match(probe["etag"]) or probe["etag"] != model["sha256"]:
                raise PipelineError(
                    f"{model['modelId']}: upstream etag {probe['etag']!r} != catalog {model['sha256']}"
                )

        if fetch_weights:
            cached = download_with_cache(
                model["upstreamUrl"],
                cache_dir / model["modelId"] / model["filename"],
                model["sha256"],
                model["sizeBytes"],
            )
            verify_artifact_header(cached, model["format"])
            staged_bin = model_dir / model["filename"]
            shutil.copyfile(cached, staged_bin)

        legal = materialize_legal_files(
            model,
            model_dir,
            fetch_remote_licenses=fetch_remote_licenses,
            strict_remote_licenses=strict_remote_licenses,
        )
        (model_dir / "README.md").write_text(
            render_model_card(model, has_notice="NOTICE" in legal),
            encoding="utf-8",
        )

        meta = {
            "modelId": model["modelId"],
            "name": model["name"],
            "filename": model["filename"],
            "format": model["format"],
            "quantization": model["quantization"],
            "sizeBytes": model["sizeBytes"],
            "sha256": model["sha256"],
            "contextSize": model["contextSize"],
            "license": model["license"],
            "attributionRequired": model["attributionRequired"],
            "attributionText": model["attributionText"],
            "upstreamRepo": model["upstreamRepo"],
            "upstreamCommit": model["upstreamCommit"],
            "upstreamUrl": model["upstreamUrl"],
            "converter": model["converter"],
            "mirroredAt": generated_at,
        }
        (model_dir / "metadata.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")

        for item in sorted(model_dir.iterdir()):
            if item.is_file():
                rel = item.relative_to(stage_dir).as_posix()
                digest, _ = compute_sha256(item)
                sha_lines.append(f"{digest}  {rel}")

        if not fetch_weights:
            sha_lines.append(f"{model['sha256']}  models/{model['modelId']}/{model['filename']}")

    sha_lines.sort(key=lambda line: line.split("  ", 1)[1])
    (stage_dir / "SHA256SUMS").write_text("\n".join(sha_lines) + "\n", encoding="utf-8")
    (stage_dir / "README.md").write_text(render_root_readme(catalog["repo"], selected), encoding="utf-8")

    manifest = build_manifest(catalog, selected, tag=tag, revision=revision, generated_at=generated_at)
    (stage_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def resolve_hf_token(token_file: Path | None = None) -> str:
    """Resolve HF write token from `--token-file` or `HF_TOKEN` env var."""
    if token_file is not None:
        token = token_file.read_text(encoding="utf-8").strip()
        if token:
            return token
    if "HF_TOKEN" in os.environ and os.environ["HF_TOKEN"].strip():
        return os.environ["HF_TOKEN"].strip()
    raise PipelineError("HF_TOKEN env var or --token-file is required for --publish")


def _load_remote_file_text(api: Any, repo_id: str, filename: str, remote_paths: set[str]) -> str | None:
    if filename not in remote_paths:
        return None
    local_path = api.hf_hub_download(repo_id=repo_id, filename=filename, repo_type="model")
    return Path(local_path).read_text(encoding="utf-8")


def publish_to_huggingface(
    catalog: dict[str, Any],
    selected: list[dict[str, Any]],
    stage_dir: Path,
    tag: str,
    create_repo_if_missing: bool,
    token_file: Path | None = None,
    api_override: Any | None = None,
    probe_fn: Any = probe_remote_artifact,
) -> dict[str, Any]:
    """Idempotently publish staged files and manifest to HuggingFace Hub."""
    if not SEMVER_TAG_RE.match(tag):
        raise PipelineError(f"Tag must match vX.Y.Z, got {tag!r}")

    if api_override is not None:
        api = api_override
        commit_op_cls = None
    else:
        token = resolve_hf_token(token_file)
        try:
            from huggingface_hub import CommitOperationAdd, HfApi
        except ImportError as exc:
            raise PipelineError("Install `huggingface_hub` to run --publish") from exc
        api = HfApi(token=token)
        commit_op_cls = CommitOperationAdd

    def make_add(path_in_repo: str, local_path: Path) -> Any:
        if commit_op_cls is not None:
            return commit_op_cls(path_in_repo=path_in_repo, path_or_fileobj=str(local_path))
        return {"path_in_repo": path_in_repo, "path_or_fileobj": str(local_path)}

    repo_id = catalog["repo"]
    if create_repo_if_missing:
        api.create_repo(repo_id=repo_id, repo_type="model", private=False, exist_ok=True)

    refs = api.list_repo_refs(repo_id=repo_id, repo_type="model")
    if any(getattr(t, "name", None) == tag for t in (getattr(refs, "tags", None) or [])):
        raise PipelineError(f"Release tag {tag!r} already exists on {repo_id}; bump version tag before publishing")

    head_sha = api.repo_info(repo_id=repo_id, repo_type="model").sha

    remote_lfs: dict[str, tuple[str | None, int | None]] = {}
    remote_paths: set[str] = set()
    for entry in api.list_repo_tree(repo_id=repo_id, recursive=True, repo_type="model"):
        remote_paths.add(entry.path)
        lfs = getattr(entry, "lfs", None)
        oid = getattr(lfs, "sha256", None) if lfs else None
        size = getattr(entry, "size", None)
        remote_lfs[entry.path] = (oid, size)

    existing_manifest: dict[str, Any] | None = None
    if remote_manifest_text := _load_remote_file_text(api, repo_id, "manifest.json", remote_paths):
        existing_manifest = json.loads(remote_manifest_text)
    existing_sums_text = _load_remote_file_text(api, repo_id, "SHA256SUMS", remote_paths)

    pre_manifest = build_manifest(
        catalog,
        selected,
        tag=tag,
        revision=head_sha,
        existing_manifest=existing_manifest,
    )
    repo_cap = int(catalog.get("softRepoCapBytes", SOFT_REPO_CAP_BYTES))
    merged_total_bytes = sum(int(m["sizeBytes"]) for m in pre_manifest["models"])
    if merged_total_bytes > repo_cap:
        raise PipelineError(
            f"Merged repository models sum to {merged_total_bytes} bytes, exceeding soft repo cap {repo_cap}"
        )

    staged_sums_lines = (stage_dir / "SHA256SUMS").read_text(encoding="utf-8").splitlines()
    selected_ids = {m["modelId"] for m in selected}
    merged_sums = merge_sha256sums(existing_sums_text, staged_sums_lines, selected_ids)
    (stage_dir / "SHA256SUMS").write_text(merged_sums, encoding="utf-8")

    # Root README should reflect all active models across prior + newly staged catalog entries.
    prior_models = (existing_manifest.get("models") or []) if existing_manifest else []
    by_id: dict[str, dict[str, Any]] = {m["modelId"]: dict(m) for m in prior_models}
    for m in catalog["models"]:
        if m["modelId"] in by_id or m["modelId"] in selected_ids:
            by_id[m["modelId"]] = dict(m)
    active_catalog_models = list(by_id.values())
    (stage_dir / "README.md").write_text(render_root_readme(repo_id, active_catalog_models), encoding="utf-8")

    binary_suffixes = tuple(FORMAT_EXTENSIONS.values())
    operations = []
    skipped_uploads: list[str] = []
    for path in sorted(stage_dir.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(stage_dir).as_posix()
        if rel == "manifest.json":
            continue
        if rel.startswith("models/") and rel.endswith(binary_suffixes):
            digest, size = compute_sha256(path)
            remote_oid, remote_size = remote_lfs.get(rel, (None, None))
            if remote_oid == digest and remote_size == size:
                skipped_uploads.append(rel)
                continue
        operations.append(make_add(rel, path))

    if operations:
        commit_info = api.create_commit(
            repo_id=repo_id,
            repo_type="model",
            operations=operations,
            commit_message=f"chore(models): sync artifacts and cards for {tag}",
            parent_commit=head_sha,
        )
        artifact_sha = commit_info.oid
    else:
        artifact_sha = head_sha

    manifest = build_manifest(
        catalog,
        selected,
        tag=tag,
        revision=artifact_sha,
        existing_manifest=existing_manifest,
    )
    for item in manifest["models"]:
        if item["modelId"] not in selected_ids:
            continue
        probe: dict[str, Any] = {"status": 0, "sizeBytes": None, "etag": ""}
        for attempt in range(3):
            try:
                probe = probe_fn(item["downloadUrl"])
            except PipelineError:
                if attempt == 2:
                    raise
                time.sleep(0.25 * (attempt + 1))
                continue
            if (
                probe.get("sizeBytes") == item["sizeBytes"]
                and SHA256_RE.match(probe.get("etag") or "")
                and probe.get("etag") == item["sha256"]
            ):
                break
            if attempt < 2:
                time.sleep(0.25 * (attempt + 1))

        if probe["sizeBytes"] is None or probe["sizeBytes"] != item["sizeBytes"]:
            raise PipelineError(
                f"Remote pre-flight size mismatch for {item['downloadUrl']}: "
                f"expected {item['sizeBytes']}, got {probe['sizeBytes']}"
            )
        if not SHA256_RE.match(probe["etag"]) or probe["etag"] != item["sha256"]:
            raise PipelineError(
                f"Remote pre-flight SHA-256 mismatch for {item['downloadUrl']}: "
                f"expected {item['sha256']}, got {probe['etag']!r}"
            )

    sums_by_rel = {
        rel: digest
        for raw in merged_sums.splitlines()
        if "  " in raw.strip()
        for digest, rel in [raw.strip().split("  ", 1)]
    }
    for item in manifest["models"]:
        rel = f"models/{item['modelId']}/{item['filename']}"
        if sums_by_rel.get(rel) != item["sha256"]:
            raise PipelineError(f"SHA256SUMS mismatch for {rel}: expected {item['sha256']}, got {sums_by_rel.get(rel)!r}")

    manifest_path = stage_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    manifest_commit = api.create_commit(
        repo_id=repo_id,
        repo_type="model",
        operations=[make_add("manifest.json", manifest_path)],
        commit_message=f"release({tag}): publish manifest pinned to {artifact_sha[:12]}",
        parent_commit=artifact_sha,
    )
    api.create_tag(repo_id=repo_id, repo_type="model", tag=tag, revision=manifest_commit.oid, exist_ok=False)
    return {
        "repo": repo_id,
        "tag": tag,
        "artifactRevision": artifact_sha,
        "manifestCommit": manifest_commit.oid,
        "skippedUploads": skipped_uploads,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Vela HuggingFace model mirroring & manifest pipeline")
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG_PATH)
    parser.add_argument("--stage-dir", type=Path, default=DEFAULT_STAGE_DIR)
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--model", action="append", dest="models", help="Model ID to process (repeatable)")
    parser.add_argument("--all", action="store_true", help="Process all catalog models")
    parser.add_argument("--tag", default="v1.0.0", help="Semver release tag (vX.Y.Z)")
    parser.add_argument("--revision", default="0" * 40, help="Pinned revision SHA for dry-run manifest")
    parser.add_argument("--approve-large", action="store_true", help="Approve artifacts > 1 GiB")
    parser.add_argument("--fetch-weights", action="store_true", help="Download and hash full binaries locally")
    parser.add_argument("--skip-upstream-probe", action="store_true", help="Skip HTTP HEAD probe of upstream URLs")
    parser.add_argument("--skip-remote-licenses", action="store_true", help="Skip fetching remote LICENSE files")
    parser.add_argument("--dry-run", action="store_true", help="Stage and validate without publishing to HF")
    parser.add_argument("--publish", action="store_true", help="Publish staged artifacts & manifest to HF")
    parser.add_argument("--create-repo", action="store_true", help="Create HF repo if it does not exist")
    parser.add_argument("--token-file", type=Path, default=None, help="File containing HF write token")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.dry_run and args.publish:
        raise PipelineError("Specify either --dry-run or --publish, not both")

    catalog = load_catalog(args.catalog)
    selected = select_models(catalog, args.models, args.all)
    enforce_size_approval(selected, approve_large=args.approve_large)

    manifest = stage_repository(
        catalog=catalog,
        selected=selected,
        stage_dir=args.stage_dir,
        cache_dir=args.cache_dir,
        tag=args.tag,
        revision=args.revision,
        fetch_weights=args.fetch_weights or args.publish,
        verify_upstream=not args.skip_upstream_probe,
        fetch_remote_licenses=not args.skip_remote_licenses,
        strict_remote_licenses=args.publish,
    )

    if args.publish:
        result = publish_to_huggingface(
            catalog=catalog,
            selected=selected,
            stage_dir=args.stage_dir,
            tag=args.tag,
            create_repo_if_missing=args.create_repo,
            token_file=args.token_file,
        )
        print(json.dumps({"status": "published", **result}, indent=2))
        return 0

    print(
        json.dumps(
            {
                "status": "dry-run-ok",
                "repo": manifest["repo"],
                "tag": manifest["tag"],
                "modelsCount": len(manifest["models"]),
                "stageDir": str(args.stage_dir),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except PipelineError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
