"""Plugin catalog sync, install/uninstall lifecycle, starter persistence, and fallback service."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from db.models import InstalledPlugin, Plugin, PluginStarter, PluginVersion, utcnow_naive
from db.session import get_db_session
from plugins.manifest import AgentManifestEntry, PluginManifest, StarterPluginManifest
from plugins.registry import build_personas_bundle, validate_plugin_manifest
from plugins.store import (
    PluginStoreClient,
    PluginStoreUnavailableError,
    PluginVerificationError,
)
from utils.logger import StructuredLogger

BUNDLED_PERSONAS_PATH = Path(__file__).resolve().parent / "bundled_personas.json"
logger = StructuredLogger("PluginService")


class PluginNotFoundError(LookupError):
    """Raised when a requested plugin or plugin version does not exist."""


def _manifest_sha256(manifest: PluginManifest) -> str:
    payload = json.dumps(manifest.model_dump(by_alias=True), sort_keys=True).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _serialize_plugin(
    manifest: PluginManifest,
    installed_row: InstalledPlugin | None,
) -> dict:
    data = manifest.model_dump(by_alias=True)
    data["installed"] = installed_row is not None and bool(installed_row.enabled)
    data["installed_version"] = installed_row.version if installed_row else None
    data.setdefault("starter_cards", [])
    return data


def _serialize_installed(row: InstalledPlugin) -> dict:
    payload = row.manifest_json if isinstance(row.manifest_json, dict) else {}
    return {
        "plugin_id": row.plugin_id,
        "version": row.version,
        "enabled": bool(row.enabled),
        "installed_at": row.installed_at.isoformat() if row.installed_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        "agents": payload.get("agents", []),
    }


class PluginCatalogService:
    """Coordinates catalog caching, DB persistence, and agent overlay lifecycle."""

    def __init__(
        self,
        store_client: PluginStoreClient | None = None,
        apply_agents_fn: Callable[[list[AgentManifestEntry], bool], None] | None = None,
        restore_agents_fn: Callable[[], None] | None = None,
    ) -> None:
        self._store_client = store_client or PluginStoreClient()
        self._apply_agents_fn = apply_agents_fn
        self._restore_agents_fn = restore_agents_fn
        self._cached_manifests: list[PluginManifest] | None = None
        self._cached_source: str = "bundled"
        self._cached_at: float = 0.0
        self._lock = threading.RLock()

    def clear_cache(self) -> None:
        """Invalidate the in-memory remote catalog TTL cache."""
        with self._lock:
            self._cached_manifests = None
            self._cached_source = "bundled"
            self._cached_at = 0.0

    def _bundled_manifests(self) -> list[PluginManifest]:
        if BUNDLED_PERSONAS_PATH.is_file():
            raw = json.loads(BUNDLED_PERSONAS_PATH.read_text(encoding="utf-8"))
            return [validate_plugin_manifest(raw)]
        return [build_personas_bundle()]

    def get_catalog_manifests(self, force_refresh: bool = False) -> tuple[list[PluginManifest], str]:
        """Return validated plugin manifests from cache, remote store, or bundled fallback."""
        bundled = self._bundled_manifests()
        if not self._store_client.store_url:
            return bundled, "bundled"

        now = time.monotonic()
        ttl = self._store_client.cache_ttl_seconds
        with self._lock:
            if (
                not force_refresh
                and self._cached_manifests is not None
                and self._cached_source == "remote"
                and (now - self._cached_at) < ttl
            ):
                return list(self._cached_manifests), self._cached_source

        try:
            remote = self._store_client.fetch_remote_catalog()
            with self._lock:
                self._cached_manifests = list(remote)
                self._cached_source = "remote"
                self._cached_at = time.monotonic()
            return remote, "remote"
        except (PluginStoreUnavailableError, PluginVerificationError) as exc:
            logger.warning("Plugin store fetch failed; using bundled fallback", error=str(exc))

        self.clear_cache()
        return bundled, "bundled_fallback"

    def _upsert_plugin_row(
        self,
        session: Session,
        manifest: PluginManifest,
        now,
        update_existing: bool = True,
    ) -> None:
        plugin_row = session.query(Plugin).filter_by(id=manifest.id).first()
        if plugin_row is None:
            try:
                with session.begin_nested():
                    plugin_row = Plugin(
                        id=manifest.id,
                        name=manifest.name,
                        description=manifest.description,
                        author=manifest.author,
                        latest_version=manifest.version,
                        capabilities=list(manifest.capabilities),
                        permissions=list(manifest.permissions),
                        created_at=now,
                        updated_at=now,
                    )
                    session.add(plugin_row)
                    session.flush()
                return
            except IntegrityError:
                plugin_row = session.query(Plugin).filter_by(id=manifest.id).first()
        if plugin_row is not None and update_existing:
            plugin_row.name = manifest.name
            plugin_row.description = manifest.description
            plugin_row.author = manifest.author
            plugin_row.latest_version = manifest.version
            plugin_row.capabilities = list(manifest.capabilities)
            plugin_row.permissions = list(manifest.permissions)
            plugin_row.updated_at = now

    def _upsert_version_row(
        self,
        session: Session,
        manifest: PluginManifest,
        now,
    ) -> None:
        version_id = f"{manifest.id}@{manifest.version}"
        payload = manifest.model_dump(by_alias=True)
        digest = _manifest_sha256(manifest)
        version_row = (
            session.query(PluginVersion)
            .filter_by(plugin_id=manifest.id, version=manifest.version)
            .first()
        )
        if version_row is None:
            try:
                with session.begin_nested():
                    session.add(
                        PluginVersion(
                            id=version_id,
                            plugin_id=manifest.id,
                            version=manifest.version,
                            min_app_version=manifest.min_app_version,
                            sha256=digest,
                            manifest_json=payload,
                            created_at=now,
                        )
                    )
                    session.flush()
                return
            except IntegrityError:
                version_row = (
                    session.query(PluginVersion)
                    .filter_by(plugin_id=manifest.id, version=manifest.version)
                    .first()
                )
        if version_row is not None and version_row.sha256 != digest:
            msg = f"Immutable plugin version '{version_id}' conflicts with stored checksum"
            raise PluginVerificationError(msg)

    def sync_catalog_to_db(
        self,
        session: Session,
        manifests: list[PluginManifest],
    ) -> None:
        """Upsert Plugin and immutable PluginVersion catalog rows."""
        with self._lock:
            now = utcnow_naive()
            for manifest in manifests:
                self._upsert_plugin_row(session, manifest, now, update_existing=True)
                self._upsert_version_row(session, manifest, now)
            session.flush()

    def _sync_parent_plugins_only(
        self,
        session: Session,
        manifests: list[PluginManifest],
        update_existing: bool = False,
    ) -> None:
        with self._lock:
            now = utcnow_naive()
            for manifest in manifests:
                self._upsert_plugin_row(
                    session,
                    manifest,
                    now,
                    update_existing=update_existing,
                )
            session.flush()

    def _sync_with_bundled_fallback(
        self,
        session: Session,
        manifests: list[PluginManifest],
        source: str,
    ) -> tuple[list[PluginManifest], str]:
        if source != "remote":
            self._sync_parent_plugins_only(
                session,
                manifests,
                update_existing=(source == "bundled"),
            )
            return manifests, source
        try:
            self.sync_catalog_to_db(session, manifests)
            return manifests, source
        except PluginVerificationError as exc:
            logger.warning(
                "Remote catalog sync verification failed; using bundled fallback",
                error=str(exc),
            )
            bundled = self._bundled_manifests()
            self._sync_parent_plugins_only(session, bundled, update_existing=False)
            return bundled, "bundled_fallback"

    def list_plugins(self, session: Session, force_refresh: bool = False) -> dict:
        """Return catalog plugins annotated with local installation state."""
        manifests, source = self.get_catalog_manifests(force_refresh=force_refresh)
        manifests, source = self._sync_with_bundled_fallback(session, manifests, source)
        installed_by_id = {
            row.plugin_id: row for row in session.query(InstalledPlugin).all()
        }
        return {
            "source": source,
            "plugins": [
                _serialize_plugin(manifest, installed_by_id.get(manifest.id))
                for manifest in manifests
            ],
        }

    def get_plugin(self, session: Session, plugin_id: str) -> dict | None:
        """Return a single plugin catalog entry by ID or None if absent."""
        catalog = self.list_plugins(session)
        return next((item for item in catalog["plugins"] if item["id"] == plugin_id), None)

    def list_installed(self, session: Session) -> list[dict]:
        """Return all installed plugins ordered by install timestamp."""
        rows = (
            session.query(InstalledPlugin)
            .order_by(InstalledPlugin.installed_at.asc())
            .all()
        )
        return [_serialize_installed(row) for row in rows]

    def _resolve_manifest_for_install(
        self,
        session: Session,
        plugin_id: str,
        version: str | None,
    ) -> tuple[PluginManifest, bool]:
        manifests, source = self.get_catalog_manifests()
        manifests, source = self._sync_with_bundled_fallback(session, manifests, source)
        for manifest in manifests:
            if manifest.id == plugin_id and (version is None or manifest.version == version):
                return manifest, source != "remote"

        if source == "remote":
            msg = f"Plugin '{plugin_id}' not found in catalog"
            raise PluginNotFoundError(msg)

        query = session.query(PluginVersion).filter_by(plugin_id=plugin_id)
        if version is not None:
            query = query.filter_by(version=version)
        version_row = query.order_by(PluginVersion.created_at.desc()).first()
        if version_row is None:
            msg = f"Plugin '{plugin_id}' not found in catalog"
            raise PluginNotFoundError(msg)
        return validate_plugin_manifest(version_row.manifest_json), False

    def sync_installed_agents(self, session: Session) -> None:
        """Restore default agents and overlay all enabled installed plugins."""
        rows = (
            session.query(InstalledPlugin)
            .filter_by(enabled=True)
            .order_by(InstalledPlugin.installed_at.asc())
            .all()
        )
        validated: list[tuple[PluginManifest, bool]] = []
        bundled_hashes = {
            manifest.id: _manifest_sha256(manifest) for manifest in self._bundled_manifests()
        }
        for row in rows:
            try:
                manifest = validate_plugin_manifest(row.manifest_json)
                raw = row.manifest_json if isinstance(row.manifest_json, dict) else {}
                is_trusted = bool(raw.get("_trusted_bundled")) or (
                    bundled_hashes.get(manifest.id) == _manifest_sha256(manifest)
                )
                validated.append((manifest, is_trusted))
            except ValueError as exc:
                logger.warning(
                    "Skipping invalid installed plugin manifest during runtime sync",
                    plugin_id=row.plugin_id,
                    error=str(exc),
                )
        if self._restore_agents_fn is not None:
            self._restore_agents_fn()
        if self._apply_agents_fn is None:
            return
        for manifest, is_trusted_bundled in validated:
            self._apply_agents_fn(manifest.agents, is_trusted_bundled)

    def restore_default_agents(self) -> None:
        """Restore the runtime agent registry to built-in defaults."""
        if self._restore_agents_fn is not None:
            self._restore_agents_fn()

    def install_plugin(
        self,
        session: Session,
        plugin_id: str,
        version: str | None = None,
        sync_runtime: bool = True,
    ) -> dict:
        """Install or upgrade a plugin and apply its validated manifest."""
        manifest, trusted_bundled = self._resolve_manifest_for_install(session, plugin_id, version)
        now = utcnow_naive()
        payload = manifest.model_dump(by_alias=True)
        if trusted_bundled:
            payload["_trusted_bundled"] = True
        row = session.query(InstalledPlugin).filter_by(plugin_id=plugin_id).first()
        if row is None:
            row = InstalledPlugin(
                plugin_id=plugin_id,
                version=manifest.version,
                manifest_json=payload,
                enabled=True,
                installed_at=now,
                updated_at=now,
            )
            session.add(row)
        else:
            row.version = manifest.version
            row.manifest_json = payload
            row.enabled = True
            row.updated_at = now
        session.flush()
        if sync_runtime:
            self.sync_installed_agents(session)
        return _serialize_installed(row)

    def uninstall_plugin(
        self,
        session: Session,
        plugin_id: str,
        sync_runtime: bool = True,
    ) -> dict:
        """Uninstall a plugin and restore defaults for non-overlaid agents."""
        row = session.query(InstalledPlugin).filter_by(plugin_id=plugin_id).first()
        if row is None:
            msg = f"Plugin '{plugin_id}' is not installed"
            raise PluginNotFoundError(msg)
        session.delete(row)
        session.flush()
        if sync_runtime:
            self.sync_installed_agents(session)
        return {"status": "uninstalled", "plugin_id": plugin_id}


def _starter_dict(row: PluginStarter) -> dict[str, Any]:
    return {
        "id": row.card_id,
        "label": row.label,
        "text": row.text,
        "agent": row.agent,
        "pluginId": row.plugin_id,
    }


def list_installed_starters(session: Session) -> list[dict[str, Any]]:
    """Return installed starters ordered by plugin, manifest position, card id."""
    rows = (
        session.query(PluginStarter)
        .order_by(PluginStarter.plugin_id, PluginStarter.position, PluginStarter.card_id)
        .all()
    )
    return [_starter_dict(row) for row in rows]


def _install_starter_once(manifest: StarterPluginManifest) -> list[dict[str, Any]]:
    with get_db_session() as session:
        card_ids = [card.id for card in manifest.starter_cards]
        for position, card in enumerate(manifest.starter_cards):
            row = session.get(PluginStarter, (manifest.id, card.id))
            if row is None:
                row = PluginStarter(plugin_id=manifest.id, card_id=card.id)
                session.add(row)
            row.label = card.label
            row.text = card.text
            row.agent = card.agent
            row.position = position
        stale = session.query(PluginStarter).filter(PluginStarter.plugin_id == manifest.id)
        if card_ids:
            stale = stale.filter(PluginStarter.card_id.notin_(card_ids))
        stale.delete(synchronize_session=False)
        session.flush()
        return list_installed_starters(session)


def install_starter_plugin(manifest: StarterPluginManifest) -> list[dict[str, Any]]:
    """Upsert a starter manifest's cards and drop cards it no longer declares."""
    try:
        return _install_starter_once(manifest)
    except IntegrityError:
        return _install_starter_once(manifest)


def uninstall_starter_plugin(plugin_id: str) -> list[dict[str, Any]]:
    """Remove every starter card owned by one plugin; idempotent."""
    with get_db_session() as session:
        session.query(PluginStarter).filter(PluginStarter.plugin_id == plugin_id).delete(
            synchronize_session=False
        )
        session.flush()
        return list_installed_starters(session)


def has_installed_starters(plugin_id: str) -> bool:
    """Return whether any starter card is still owned by the plugin id."""
    with get_db_session() as session:
        return (
            session.query(PluginStarter.card_id)
            .filter(PluginStarter.plugin_id == plugin_id)
            .first()
            is not None
        )
