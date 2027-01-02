import os

from langchain_core.tools import tool

from utils import config, env_keys

DuckDuckGoSearchResults = None
_tavily_tool = None


def _get_tavily_tool():
    global _tavily_tool
    if _tavily_tool is None:
        api_key = (config.get(env_keys.TAVILY_API_KEY, "") or "").strip()
        if not api_key:
            return None
        os.environ[env_keys.TAVILY_API_KEY] = api_key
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
    tavily = _get_tavily_tool()
    if tavily is not None:
        try:
            return tavily.invoke({"query": query})
        except Exception:
            pass
    try:
        return _get_duckduckgo_cls()().invoke({"query": query})
    except Exception as exc:
        return f"Error: web search is unavailable ({type(exc).__name__}: {exc})."
