"""Authoritative settings read path for the backend (decision ADR-0011).

Every read goes through `get`, and each call reads the current environment —
no startup snapshot — so tests that change `os.environ` mid-run keep working.
Defaults stay at call sites because several callers intentionally use different
fallbacks for the same key (e.g. GOOGLE_CLIENT_ID uses '', 'mock_id', and no
default). `utils/env_keys.py` owns the key names; this module owns the read.
"""

import os


def get(key: str, default: str | None = None) -> str | None:
    """Return the current value of an environment setting, or `default`.

    Calls without a default forward a single argument to `os.getenv` so that
    existing `patch("...os.getenv")` lambdas with a one-argument signature keep
    working unchanged.
    """
    if default is None:
        return os.getenv(key)
    return os.getenv(key, default)
