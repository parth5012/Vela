import functools
import inspect
import threading
from datetime import datetime, timezone
from types import SimpleNamespace

from utils import config, env_keys


def lazy_traceable(*t_args, **t_kwargs):
    """Defer importing langsmith.traceable until the decorated function is first called."""

    def decorator(fn):
        lock = threading.Lock()
        traced_fn = None

        def _get_traced():
            nonlocal traced_fn
            if traced_fn is None:
                with lock:
                    if traced_fn is None:
                        from langsmith import traceable

                        traced_fn = traceable(*t_args, **t_kwargs)(fn)
            return traced_fn

        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def async_wrapper(*args, **kwargs):
                return await _get_traced()(*args, **kwargs)

            return async_wrapper

        @functools.wraps(fn)
        def sync_wrapper(*args, **kwargs):
            return _get_traced()(*args, **kwargs)

        return sync_wrapper

    return decorator


def to_naive_utc(dt_or_iso: datetime | str | None) -> datetime | None:
    """Normalize a datetime object or ISO-8601 string to a timezone-naive UTC datetime.

    Google Credentials.expired internally compares self.expiry with datetime.datetime.utcnow(),
    which is offset-naive. If self.expiry is offset-aware, Python raises TypeError.
    This helper guarantees that any aware datetime/string is converted to UTC and stripped of tzinfo.
    """
    if dt_or_iso is None:
        return None
    if isinstance(dt_or_iso, str):
        val = dt_or_iso.strip()
        if not val:
            return None
        val = val.replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(val)
        except (ValueError, TypeError):
            return None
    elif isinstance(dt_or_iso, datetime):
        dt = dt_or_iso
    else:
        return None

    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt

@lazy_traceable(name='Title Generation')
def get_title(conversation: str):
    google_api_key = (config.get(env_keys.GOOGLE_API_KEY, "") or "").strip()
    if not google_api_key or google_api_key.startswith("your_"):
        return SimpleNamespace(content=_local_title(conversation))
    try:
        from utils.llm import get_llm

        return get_llm().invoke(
            "Return the Title for this conversation below , do not generate any other word except for the title no preamble : \n Conversation \n"
            + conversation
        )
    except Exception:
        return SimpleNamespace(content=_local_title(conversation))


def _local_title(conversation: str) -> str:
    normalized = " ".join(conversation.split())
    return normalized[:60] or "New Chat"
