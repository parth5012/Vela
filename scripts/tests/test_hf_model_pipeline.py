"""Tests for the HF-05 HuggingFace model mirroring & manifest pipeline."""

from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import hf_model_pipeline as pipeline


class _FakeHfApi:
    """In-memory mock of huggingface_hub.HfApi for publish flow tests."""

    def __init__(self, remote_files: dict[str, str] | None = None, existing_tags: list[str] | None = None) -> None:
        self.remote_files = dict(remote_files or {})
        self.existing_tags = list(existing_tags or [])
        self.remote_lfs: dict[str, tuple[str | None, int | None]] = {}
        self.commits: list[dict[str, object]] = []
        self.created_tags: list[tuple[str, str, bool]] = []
        self.created_repos: list[str] = []
        self._commit_seq = 0
        self._head_sha = "f" * 40
        self._tmp = tempfile.TemporaryDirectory()

    def close(self) -> None:
        self._tmp.cleanup()

    def create_repo(self, repo_id: str, repo_type: str, private: bool, exist_ok: bool) -> None:
        self.created_repos.append(repo_id)

    def list_repo_refs(self, repo_id: str, repo_type: str) -> SimpleNamespace:
        return SimpleNamespace(tags=[SimpleNamespace(name=t) for t in self.existing_tags])

    def list_repo_tree(self, repo_id: str, recursive: bool, repo_type: str) -> list[SimpleNamespace]:
        entries = []
        all_paths = sorted(set(self.remote_files) | set(self.remote_lfs))
        for path in all_paths:
            oid, size = self.remote_lfs.get(path, (None, None))
            lfs = SimpleNamespace(sha256=oid) if oid else None
            entries.append(SimpleNamespace(path=path, size=size, lfs=lfs))
        return entries

    def hf_hub_download(self, repo_id: str, filename: str, repo_type: str) -> str:
        dest = Path(self._tmp.name) / filename
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(self.remote_files[filename], encoding="utf-8")
        return str(dest)

    def create_commit(
        self,
        repo_id: str,
        repo_type: str,
        operations: list[dict[str, str]],
        commit_message: str,
        parent_commit: str | None = None,
    ) -> SimpleNamespace:
        if parent_commit is not None and parent_commit != self._head_sha:
            raise pipeline.PipelineError(f"Branch moved: expected {parent_commit}, head is {self._head_sha}")
        self._commit_seq += 1
        oid = f"{self._commit_seq:040x}"
        self._head_sha = oid
        self.commits.append(
            {
                "oid": oid,
                "message": commit_message,
                "parent_commit": parent_commit,
                "paths": [op["path_in_repo"] for op in operations],
            }
        )
        for op in operations:
            self.remote_files[op["path_in_repo"]] = Path(op["path_or_fileobj"]).read_text(
                encoding="utf-8", errors="replace"
            )
        return SimpleNamespace(oid=oid)

    def repo_info(self, repo_id: str, repo_type: str) -> SimpleNamespace:
        return SimpleNamespace(sha=self._head_sha)

    def create_tag(self, repo_id: str, repo_type: str, tag: str, revision: str, exist_ok: bool) -> None:
        self.created_tags.append((tag, revision, exist_ok))


class HfModelPipelineTests(unittest.TestCase):
    def test_catalog_loads_and_matches_8_verified_models(self) -> None:
        catalog = pipeline.load_catalog()
        self.assertEqual(catalog["repo"], "parth5012/vela-models")
        self.assertEqual(len(catalog["models"]), 8)
        total = sum(m["sizeBytes"] for m in catalog["models"])
        self.assertLessEqual(total, pipeline.SOFT_REPO_CAP_BYTES)

    def test_validate_catalog_rejects_disallowed_license_and_traversal(self) -> None:
        catalog = pipeline.load_catalog()
        bad_lic = dict(catalog["models"][0], license="proprietary")
        with self.assertRaises(pipeline.PipelineError):
            pipeline.validate_catalog_entry(bad_lic)

        bad_path = dict(catalog["models"][0], licenseFiles={"../../escape": "https://huggingface.co/x"})
        with self.assertRaises(pipeline.PipelineError):
            pipeline.validate_catalog_entry(bad_path)

        bad_scheme = dict(catalog["models"][0], upstreamUrl="file:///etc/passwd")
        with self.assertRaises(pipeline.PipelineError):
            pipeline.validate_catalog_entry(bad_scheme)

        bad_floor = dict(catalog["models"][0], minRamGb=0)
        with self.assertRaises(pipeline.PipelineError):
            pipeline.validate_catalog_entry(bad_floor)

        bad_name = dict(catalog["models"][0], name="  ")
        with self.assertRaises(pipeline.PipelineError):
            pipeline.validate_catalog_entry(bad_name)

        with self.assertRaises(pipeline.PipelineError):
            pipeline._clear_stage_dir(Path(tempfile.gettempdir()))

    def test_large_artifact_requires_manual_approval(self) -> None:
        catalog = pipeline.load_catalog()
        large = pipeline.select_models(catalog, ["phi-4-mini-instruct-q4km"], select_all=False)
        with self.assertRaises(pipeline.PipelineError):
            pipeline.enforce_size_approval(large, approve_large=False)
        pipeline.enforce_size_approval(large, approve_large=True)

    def test_validate_manifest_enforces_exact_pinned_revision_url(self) -> None:
        catalog = pipeline.load_catalog()
        selected = pipeline.select_models(catalog, ["needle3-20layer-cact"], select_all=False)
        manifest = pipeline.build_manifest(catalog, selected, tag="v1.0.0", revision="a" * 40)
        manifest["models"][0]["downloadUrl"] = (
            "https://huggingface.co/parth5012/vela-models/resolve/HEAD/models/needle3-20layer-cact/needle3.cact"
        )
        with self.assertRaises(pipeline.PipelineError):
            pipeline.validate_manifest(manifest)

    def test_stage_repository_cleans_stale_files_and_generates_llama_notice(self) -> None:
        catalog = pipeline.load_catalog()
        selected = pipeline.select_models(
            catalog, ["needle3-20layer-cact", "llama-3-2-1b-instruct-q4km"], select_all=False
        )
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp) / "stage"
            cache = Path(tmp) / "cache"
            stale_file = stage / "models" / "phi-4-mini-instruct-q4km" / "Phi-4-mini-instruct-Q4_K_M.gguf"
            stale_file.parent.mkdir(parents=True, exist_ok=True)
            stale_file.write_bytes(b"stale")

            manifest = pipeline.stage_repository(
                catalog=catalog,
                selected=selected,
                stage_dir=stage,
                cache_dir=cache,
                tag="v1.0.0",
                revision="b" * 40,
                fetch_weights=False,
                verify_upstream=False,
                fetch_remote_licenses=False,
            )
            self.assertFalse(stale_file.exists())
            self.assertEqual(len(manifest["models"]), 2)
            sums_lines = (stage / "SHA256SUMS").read_text(encoding="utf-8").splitlines()
            needle_entries = [line for line in sums_lines if line.endswith("needle3.cact")]
            self.assertEqual(len(needle_entries), 1)
            llama_dir = stage / "models" / "llama-3-2-1b-instruct-q4km"
            self.assertIn("Built with Llama", (llama_dir / "README.md").read_text(encoding="utf-8"))
            self.assertIn("Llama 3.2 Community License", (llama_dir / "NOTICE").read_text(encoding="utf-8"))
            self.assertTrue((llama_dir / "USE_POLICY").is_file())

    def test_verify_artifact_header_and_sha256_cache_skip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.gguf"
            bad.write_bytes(b"NOT_GGUF_DATA")
            with self.assertRaises(pipeline.PipelineError):
                pipeline.verify_artifact_header(bad, "gguf")

            good = Path(tmp) / "good.gguf"
            payload = b"GGUF\x03\x00\x00\x00test"
            good.write_bytes(payload)
            pipeline.verify_artifact_header(good, "gguf")
            expected_hash = hashlib.sha256(payload).hexdigest()
            resolved = pipeline.download_with_cache(
                "https://huggingface.co/example/should-not-hit-network",
                good,
                expected_hash,
                len(payload),
            )
            self.assertEqual(resolved, good)

    def test_publish_two_commit_flow_skips_duplicate_lfs_and_merges_partial_catalog(self) -> None:
        catalog = pipeline.load_catalog()
        needle = pipeline.select_models(catalog, ["needle3-20layer-cact"], select_all=False)[0]
        smol = pipeline.select_models(catalog, ["smollm-135m-instruct-q4km"], select_all=False)[0]
        prior_manifest = pipeline.build_manifest(catalog, [needle], tag="v1.0.0", revision="a" * 40)

        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp) / "stage"
            cache = Path(tmp) / "cache"
            pipeline.stage_repository(
                catalog=catalog,
                selected=[smol],
                stage_dir=stage,
                cache_dir=cache,
                tag="v1.1.0",
                revision="0" * 40,
                fetch_weights=False,
                verify_upstream=False,
                fetch_remote_licenses=False,
            )
            bin_path = stage / "models" / smol["modelId"] / smol["filename"]
            bin_payload = b"GGUFdummy"
            bin_path.write_bytes(bin_payload)
            bin_digest = hashlib.sha256(bin_payload).hexdigest()

            fake_api = _FakeHfApi(
                remote_files={
                    "manifest.json": json.dumps(prior_manifest),
                    "SHA256SUMS": f"{needle['sha256']}  models/{needle['modelId']}/{needle['filename']}\n",
                },
                existing_tags=["v1.0.0"],
            )
            fake_api.remote_lfs[f"models/{smol['modelId']}/{smol['filename']}"] = (bin_digest, len(bin_payload))

            def fake_probe(url: str) -> dict[str, object]:
                return {"status": 302, "sizeBytes": smol["sizeBytes"], "etag": smol["sha256"]}

            try:
                result = pipeline.publish_to_huggingface(
                    catalog=catalog,
                    selected=[smol],
                    stage_dir=stage,
                    tag="v1.1.0",
                    create_repo_if_missing=True,
                    api_override=fake_api,
                    probe_fn=fake_probe,
                )
            finally:
                fake_api.close()
            self.assertEqual(result["skippedUploads"], [f"models/{smol['modelId']}/{smol['filename']}"])
            self.assertEqual(len(fake_api.commits), 2)
            self.assertNotIn("manifest.json", fake_api.commits[0]["paths"])
            self.assertEqual(fake_api.commits[1]["paths"], ["manifest.json"])
            self.assertEqual(fake_api.created_tags, [("v1.1.0", fake_api.commits[1]["oid"], False)])

            published_manifest = json.loads(fake_api.remote_files["manifest.json"])
            ids = [m["modelId"] for m in published_manifest["models"]]
            self.assertEqual(ids, ["needle3-20layer-cact", "smollm-135m-instruct-q4km"])
            self.assertEqual(published_manifest["models"][0]["revision"], "a" * 40)
            self.assertEqual(published_manifest["models"][1]["revision"], fake_api.commits[0]["oid"])

    def test_publish_rejects_existing_tag_and_preflight_mismatch(self) -> None:
        catalog = pipeline.load_catalog()
        needle = pipeline.select_models(catalog, ["needle3-20layer-cact"], select_all=False)[0]
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp) / "stage"
            pipeline.stage_repository(
                catalog=catalog,
                selected=[needle],
                stage_dir=stage,
                cache_dir=Path(tmp) / "cache",
                tag="v1.0.0",
                revision="0" * 40,
                fetch_weights=False,
                verify_upstream=False,
                fetch_remote_licenses=False,
            )
            dup_tag_api = _FakeHfApi(existing_tags=["v1.0.0"])
            try:
                with self.assertRaises(pipeline.PipelineError):
                    pipeline.publish_to_huggingface(
                        catalog=catalog,
                        selected=[needle],
                        stage_dir=stage,
                        tag="v1.0.0",
                        create_repo_if_missing=True,
                        api_override=dup_tag_api,
                    )
                self.assertEqual(len(dup_tag_api.commits), 0)
            finally:
                dup_tag_api.close()

            bad_probe_api = _FakeHfApi()
            try:
                with self.assertRaises(pipeline.PipelineError):
                    pipeline.publish_to_huggingface(
                        catalog=catalog,
                        selected=[needle],
                        stage_dir=stage,
                        tag="v1.0.0",
                        create_repo_if_missing=True,
                        api_override=bad_probe_api,
                        probe_fn=lambda _url: {"status": 200, "sizeBytes": None, "etag": ""},
                    )
                self.assertEqual(len(bad_probe_api.created_tags), 0)
            finally:
                bad_probe_api.close()

    def test_resolve_token_and_cli_main_dry_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            token_path = Path(tmp) / "token.txt"
            token_path.write_text("hf_secret_123\n", encoding="utf-8")
            self.assertEqual(pipeline.resolve_hf_token(token_path), "hf_secret_123")

            with patch.dict(os.environ, {}, clear=True), self.assertRaises(pipeline.PipelineError):
                pipeline.resolve_hf_token(None)

            rc = pipeline.main(
                [
                    "--dry-run",
                    "--skip-upstream-probe",
                    "--skip-remote-licenses",
                    "--model",
                    "needle3-20layer-cact",
                    "--stage-dir",
                    str(Path(tmp) / "cli-stage"),
                ]
            )
            self.assertEqual(rc, 0)

    def test_strict_remote_licenses_uses_full_apache_and_llama_and_blocks_mit_placeholder(self) -> None:
        catalog = pipeline.load_catalog()
        smol = pipeline.select_models(catalog, ["smollm-135m-instruct-q4km"], select_all=False)[0]
        llama = pipeline.select_models(catalog, ["llama-3-2-1b-instruct-q4km"], select_all=False)[0]
        unbacked_mit = dict(
            pipeline.select_models(catalog, ["phi-4-mini-instruct-q4km"], select_all=False)[0],
            licenseFiles={},
        )
        with tempfile.TemporaryDirectory() as tmp:
            smol_dir = Path(tmp) / "smol"
            smol_dir.mkdir()
            written = pipeline.materialize_legal_files(
                smol, smol_dir, fetch_remote_licenses=False, strict_remote_licenses=True
            )
            self.assertIn("Apache License", written["LICENSE"])
            self.assertGreater(len(written["LICENSE"]), 5000)

            llama_dir = Path(tmp) / "llama"
            llama_dir.mkdir()
            llama_written = pipeline.materialize_legal_files(
                llama, llama_dir, fetch_remote_licenses=False, strict_remote_licenses=True
            )
            self.assertIn("LLAMA 3.2 COMMUNITY LICENSE AGREEMENT", llama_written["LICENSE"])
            self.assertIn("Acceptable Use Policy", llama_written["USE_POLICY"])

            mit_dir = Path(tmp) / "mit"
            mit_dir.mkdir()
            with self.assertRaises(pipeline.PipelineError):
                pipeline.materialize_legal_files(
                    unbacked_mit, mit_dir, fetch_remote_licenses=False, strict_remote_licenses=True
                )

    def test_merge_sha256sums_preserves_retained_files_and_publish_checks_merged_cap(self) -> None:
        existing = "aaaa  models/smollm-135m-instruct-q4km/old.gguf\n"
        staged = ["bbbb  models/smollm-135m-instruct-q4km/new.gguf"]
        merged = pipeline.merge_sha256sums(existing, staged, {"smollm-135m-instruct-q4km"})
        self.assertIn("aaaa  models/smollm-135m-instruct-q4km/old.gguf", merged)
        self.assertIn("bbbb  models/smollm-135m-instruct-q4km/new.gguf", merged)

        catalog = dict(pipeline.load_catalog(), softRepoCapBytes=120_000_000)
        needle = pipeline.select_models(catalog, ["needle3-20layer-cact"], select_all=False)[0]
        smol = pipeline.select_models(catalog, ["smollm-135m-instruct-q4km"], select_all=False)[0]
        prior_manifest = pipeline.build_manifest(catalog, [needle], tag="v1.0.0", revision="a" * 40)

        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp) / "stage"
            pipeline.stage_repository(
                catalog=catalog,
                selected=[smol],
                stage_dir=stage,
                cache_dir=Path(tmp) / "cache",
                tag="v1.1.0",
                revision="0" * 40,
                fetch_weights=False,
                verify_upstream=False,
                fetch_remote_licenses=False,
            )
            fake_api = _FakeHfApi(
                remote_files={"manifest.json": json.dumps(prior_manifest)},
                existing_tags=["v1.0.0"],
            )
            try:
                with self.assertRaises(pipeline.PipelineError):
                    pipeline.publish_to_huggingface(
                        catalog=catalog,
                        selected=[smol],
                        stage_dir=stage,
                        tag="v1.1.0",
                        create_repo_if_missing=True,
                        api_override=fake_api,
                    )
                self.assertEqual(len(fake_api.commits), 0)
            finally:
                fake_api.close()


if __name__ == "__main__":
    unittest.main()
