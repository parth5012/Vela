import os

from langchain_core.tools import tool

from utils import config, env_keys

# Kept as a module-level None placeholder so unittest.mock.patch
# ("tools.web_search.DuckDuckGoSearchResults") works without eagerly importing
# langchain_community.
DuckDuckGoSearchResults = None
_tavily_tool = None


def _get_tavily_tool():
    global _tavily_tool
    if "tavily_tool" in globals():
        return globals()["tavily_tool"]
    if _tavily_tool is None:
        from langchain_tavily import TavilySearch

        # Ensure your environment variable is set
        os.environ[env_keys.TAVILY_API_KEY] = (
            config.get(env_keys.TAVILY_API_KEY, "") or "mock_key"
        )
        # Instantiate the tool with your desired defaults
        _tavily_tool = TavilySearch(
            max_results=3,  # Keep to 3-5 to save your LLM context window
            topic="general",  # Can be "general", "news", or "finance"
            search_depth="advanced",  # Uncomment for deeper, more thorough scraping
            include_answer=True,  # Uncomment if you want Tavily's short AI summary included
        )
    return _tavily_tool


def _get_duckduckgo_search_results():
    global DuckDuckGoSearchResults
    if DuckDuckGoSearchResults is None:
        from langchain_community.tools import (
            DuckDuckGoSearchResults as _DuckDuckGoSearchResults,
        )

        DuckDuckGoSearchResults = _DuckDuckGoSearchResults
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
        return _get_duckduckgo_search_results()().invoke({"query": query})
