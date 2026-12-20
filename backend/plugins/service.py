"""Install, uninstall and list starter cards for catalog plugins."""

from __future__ import annotations

from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from db.models import PluginStarter
from db.session import get_db_session
from plugins.manifest import PluginManifest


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


def _install_once(manifest: PluginManifest) -> list[dict[str, Any]]:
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


def install_plugin(manifest: PluginManifest) -> list[dict[str, Any]]:
    """Upsert a manifest's cards and drop cards it no longer declares."""
    try:
        return _install_once(manifest)
    except IntegrityError:
        return _install_once(manifest)


def uninstall_plugin(plugin_id: str) -> list[dict[str, Any]]:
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
