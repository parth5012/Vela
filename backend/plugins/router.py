"""FastAPI routes for the plugin catalog and starter install/uninstall."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from db.session import get_db_session
from plugins.catalog import get_catalog_service, get_plugin
from plugins.manifest import PluginManifest
from plugins.service import (
    has_installed_starters,
    install_plugin,
    list_installed_starters,
    uninstall_plugin,
)

plugins_router = APIRouter(prefix="/api/plugins", tags=["plugins"])


def _require_plugin(plugin_id: str) -> PluginManifest:
    manifest = get_plugin(plugin_id)
    if manifest is None:
        raise HTTPException(status_code=404, detail=f"Unknown plugin: {plugin_id}")
    return manifest


@plugins_router.get("")
def list_plugins() -> dict[str, Any]:
    catalog = get_catalog_service().get_catalog()
    with get_db_session() as session:
        starters = list_installed_starters(session)
    return {"plugins": catalog.as_dicts(), "starters": starters}


@plugins_router.post("/{plugin_id}/install")
def install(plugin_id: str) -> dict[str, Any]:
    manifest = _require_plugin(plugin_id)
    return {"starters": install_plugin(manifest)}


@plugins_router.post("/{plugin_id}/uninstall")
def uninstall(plugin_id: str) -> dict[str, Any]:
    if get_plugin(plugin_id) is None and not has_installed_starters(plugin_id):
        raise HTTPException(status_code=404, detail=f"Unknown plugin: {plugin_id}")
    return {"starters": uninstall_plugin(plugin_id)}
