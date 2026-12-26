import os

from langchain_core.tools import tool

from utils import config, env_keys

DuckDuckGoSearchResults = None
_tavily_tool = None


def _get_tavily_tool():
    global _tavily_tool
    if _tavily_tool is None:
        os.environ[env_keys.TAVILY_API_KEY] = config.get(env_keys.TAVILY_API_KEY, "") or "mock_key"
        from langchain_tavily import TavilySearch

        _tavily_tool = TavilySearch(
            max_results=3,
            topic="general",
            search_depth="advanced",
            include_answer=True,
        )
    return _tavily_tool


def _get_duckduckgo_cls():
    global DuckDuckGoSearchResults
    if DuckDuckGoSearchResults is None:
        from langchain_community.tools import DuckDuckGoSearchResults as _ddg_cls

        DuckDuckGoSearchResults = _ddg_cls
    return DuckDuckGoSearchResults


def __getattr__(name: str):
    if name == "tavily_tool":
        return _get_tavily_tool()
    msg = f"module {__name__!r} has no attribute {name!r}"
    raise AttributeError(msg)


@tool
def web_search(query: str) -> str:
    """Search the web for up-to-date information on a query."""
    try:
        results = _get_tavily_tool().invoke({"query": query})
        return results
    except Exception:
        return _get_duckduckgo_cls()().invoke({"query": query})
