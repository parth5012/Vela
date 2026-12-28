"""Lazy exports for backend tool registry."""

import threading

_TOOLS_LOCK = threading.Lock()


def _load_tools_list() -> list:
    """Import tool modules on demand and cache the single mutable tools_list."""
    with _TOOLS_LOCK:
        cached = globals().get("tools_list")
        if cached is not None:
            return cached

        from tools.calendar import calendar_create_event, calendar_list_events
        from tools.code_exec import run_python_code
        from tools.device_agent import (
            device_app_clear_data,
            device_app_force_stop,
            device_app_install,
            device_app_permission_grant,
            device_app_permission_revoke,
            device_app_set_state,
            device_app_uninstall,
            device_info,
            device_open_app,
            device_press_key,
            device_screen_read,
            device_screenshot,
            device_scroll,
            device_set_volume,
            device_setting_put,
            device_swipe,
            device_tap,
            device_type,
        )
        from tools.gmail import gmail_read_emails, gmail_send_email
        from tools.liquid_decision import liquid_decision
        from tools.memory import delete_user_memory, save_user_memory
        from tools.notify import save_briefing_watch_item
        from tools.status_update import send_status_message
        from tools.web_search import web_search
        from tools.webview_browser import webview_browser

        loaded = [
            run_python_code,
            web_search,
            save_user_memory,
            delete_user_memory,
            send_status_message,
            webview_browser,
            save_briefing_watch_item,
            gmail_send_email,
            gmail_read_emails,
            calendar_list_events,
            calendar_create_event,
            device_screen_read,
            device_tap,
            device_type,
            device_scroll,
            device_swipe,
            device_press_key,
            device_open_app,
            device_set_volume,
            device_screenshot,
            device_info,
            device_app_permission_grant,
            device_app_permission_revoke,
            device_setting_put,
            device_app_force_stop,
            device_app_set_state,
            device_app_clear_data,
            device_app_install,
            device_app_uninstall,
            liquid_decision,
        ]
        globals()["tools_list"] = loaded
        return loaded


def __getattr__(name: str) -> object:
    if name == "tools_list":
        return _load_tools_list()
    msg = f"module {__name__!r} has no attribute {name!r}"
    raise AttributeError(msg)


__all__ = ["tools_list"]
