import importlib
import os

from langchain_core.callbacks import BaseCallbackHandler
from langchain_core.embeddings import Embeddings

from utils import config, env_keys
from utils.logger import StructuredLogger

logger = StructuredLogger("llm_fallback")

# Optional provider SDK classes are resolved lazily inside get_llm() /
# get_embeddings() so importing utils.llm does not pull heavy provider clients.
# Module-level None placeholders keep unittest.mock.patch("utils.llm.<Class>")
# working without eagerly importing the SDK.
ChatCohere = None
ChatGoogleGenerativeAI = None
ChatGroq = None
ChatOpenAI = None
ChatOpenRouter = None
GoogleGenerativeAIEmbeddings = None
JinaEmbeddings = None
VoyageAIEmbeddings = None

_PROVIDER_MODULES: dict[str, str] = {
    "ChatCohere": "langchain_cohere",
    "ChatGoogleGenerativeAI": "langchain_google_genai",
    "ChatGroq": "langchain_groq",
    "ChatOpenAI": "langchain_openai",
    "ChatOpenRouter": "langchain_openrouter",
    "GoogleGenerativeAIEmbeddings": "langchain_google_genai",
    "JinaEmbeddings": "langchain_community.embeddings",
    "VoyageAIEmbeddings": "langchain_voyageai",
}


def _resolve_provider(name: str):
    provider = globals()[name]
    if provider is None:
        provider = getattr(importlib.import_module(_PROVIDER_MODULES[name]), name)
        globals()[name] = provider
    return provider

# Re-exported here so embedding producers and the pgvector schema share one
# width. All providers below (primary Gemini + Voyage/Jina fallbacks) are
# pinned to this dimensionality to match db/models.py:MemoryVector.
try:
    from db.models import EMBEDDING_DIMENSIONS
except ImportError:  # pragma: no cover - db package unavailable (docs/tests)
    EMBEDDING_DIMENSIONS = 512


class FallbackLoggingHandler(BaseCallbackHandler):
    def on_llm_start(self, serialized, prompts, **kwargs):
        model_name = serialized.get("kwargs", {}).get("model") or serialized.get(
            "name", "Unknown Model"
        )
        logger.info("Attempting LLM invocation", model=model_name)

    def on_llm_error(self, error, **kwargs):
        logger.warning("LLM model failed, attempting fallback", error=str(error))

    def on_llm_end(self, response, **kwargs):
        logger.info("LLM model execution completed successfully")


class FallbackEmbeddings(Embeddings):
    def __init__(self, embeddings_list: list[Embeddings]):
        self.embeddings_list = embeddings_list

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        for emb in self.embeddings_list:
            try:
                provider_name: str = emb.__class__.__name__
                logger.info("Attempting document embedding", provider=provider_name)
                result = emb.embed_documents(texts)
                logger.info("Success embedding documents", provider=provider_name)
                return result
            except Exception as e:
                logger.warning(
                    "Embedding provider failed, trying fallback",
                    provider=provider_name,
                    error=str(e),
                )
        raise RuntimeError("All embedding providers failed.")

    def embed_query(self, text: str) -> list[float]:
        for emb in self.embeddings_list:
            try:
                provider_name = emb.__class__.__name__
                logger.info("Attempting query embedding", provider=provider_name)
                result = emb.embed_query(text)
                logger.info("Success embedding query", provider=provider_name)
                return result
            except Exception as e:
                logger.warning(
                    "Embedding provider failed, trying fallback",
                    provider=provider_name,
                    error=str(e),
                )
        raise RuntimeError("All embedding providers failed.")


_LLM_PROVIDER_OVERRIDE = None
_EMBEDDINGS_OVERRIDE = None
_LLM_CACHE: tuple | None = None
_EMBEDDINGS_CACHE: tuple | None = None


def set_llm_provider(provider):
    """Set a global override for get_llm() in tests."""
    global _LLM_PROVIDER_OVERRIDE
    _LLM_PROVIDER_OVERRIDE = provider


def reset_llm_provider():
    """Reset the global LLM provider override."""
    global _LLM_PROVIDER_OVERRIDE, _LLM_CACHE
    _LLM_PROVIDER_OVERRIDE = None
    _LLM_CACHE = None


def set_embeddings_provider(provider):
    """Set a global override for get_embeddings() in tests."""
    global _EMBEDDINGS_OVERRIDE
    _EMBEDDINGS_OVERRIDE = provider


def reset_embeddings_provider():
    """Reset the global embeddings override."""
    global _EMBEDDINGS_OVERRIDE, _EMBEDDINGS_CACHE
    _EMBEDDINGS_OVERRIDE = None
    _EMBEDDINGS_CACHE = None


def _llm_cache_key() -> tuple:
    return (
        config.get(env_keys.GOOGLE_API_KEY, ""),
        config.get(env_keys.GROQ_API_KEY, ""),
        config.get(env_keys.OPENROUTER_API_KEY, ""),
        config.get(env_keys.COHERE_API_KEY, ""),
        config.get(env_keys.LIQUID_API_KEY, ""),
        config.get(env_keys.LIQUID_MODEL, "lfm-d1"),
        config.get(env_keys.LIQUID_BASE_URL, "https://api.liquid.ai/v1"),
    )


def get_llm():
    global _LLM_CACHE
    if _LLM_PROVIDER_OVERRIDE is not None:
        if callable(_LLM_PROVIDER_OVERRIDE) and not hasattr(_LLM_PROVIDER_OVERRIDE, "bind_tools"):
            return _LLM_PROVIDER_OVERRIDE()
        return _LLM_PROVIDER_OVERRIDE

    cache_key = _llm_cache_key()
    if _LLM_CACHE is not None and _LLM_CACHE[0] == cache_key:
        return _LLM_CACHE[1]

    google_api_key = config.get(env_keys.GOOGLE_API_KEY, "")
    primary_llm = _resolve_provider("ChatGoogleGenerativeAI")(
        model="gemini-2.5-flash",
        google_api_key=google_api_key,
        callbacks=[FallbackLoggingHandler()],
        max_retries=3,
    )

    fallbacks = []

    groq_api_key = config.get(env_keys.GROQ_API_KEY, "")
    if groq_api_key and not groq_api_key.startswith("your_"):
        fallbacks.append(
            _resolve_provider("ChatGroq")(
                model="openai/gpt-oss-120b",
                groq_api_key=groq_api_key,
                callbacks=[FallbackLoggingHandler()],
                max_retries=3,
            )
        )

    openrouter_api_key = config.get(env_keys.OPENROUTER_API_KEY, "")
    if openrouter_api_key and not openrouter_api_key.startswith("your_"):
        fallbacks.append(
            _resolve_provider("ChatOpenRouter")(
                # model="anthropic/claude-sonnet-5",
                model="nvidia/nemotron-3-ultra-550b-a55b:free",
                api_key=openrouter_api_key,
                # base_url="https://openrouter.ai/api/v1",
                callbacks=[FallbackLoggingHandler()],
                max_retries=3,
            )
        )

    cohere_api_key = config.get(env_keys.COHERE_API_KEY, "")
    if cohere_api_key and not cohere_api_key.startswith("your_"):
        fallbacks.append(
            _resolve_provider("ChatCohere")(
                # model="command-r-plus",
                model="command-a-03-2025",
                cohere_api_key=cohere_api_key,
                callbacks=[FallbackLoggingHandler()],
                # max_retries=3,
            )
        )

    liquid_api_key = config.get(env_keys.LIQUID_API_KEY, "")
    if liquid_api_key and not liquid_api_key.startswith("your_"):
        fallbacks.append(
            _resolve_provider("ChatOpenAI")(
                model=config.get(env_keys.LIQUID_MODEL, "lfm-d1"),
                api_key=liquid_api_key,
                base_url=config.get(env_keys.LIQUID_BASE_URL, "https://api.liquid.ai/v1"),
                callbacks=[FallbackLoggingHandler()],
                max_retries=3,
            )
        )

    if fallbacks:
        result = primary_llm.with_fallbacks(fallbacks)
    else:
        result = primary_llm
    _LLM_CACHE = (cache_key, result)
    return result


def get_embeddings():
    global _EMBEDDINGS_CACHE
    if _EMBEDDINGS_OVERRIDE is not None:
        if callable(_EMBEDDINGS_OVERRIDE) and not hasattr(_EMBEDDINGS_OVERRIDE, "embed_query"):
            return _EMBEDDINGS_OVERRIDE()
        return _EMBEDDINGS_OVERRIDE

    cache_key = (
        config.get(env_keys.GOOGLE_API_KEY, ""),
        config.get(env_keys.VOYAGE_API_KEY, ""),
        config.get(env_keys.JINA_API_KEY, ""),
    )
    if _EMBEDDINGS_CACHE is not None and _EMBEDDINGS_CACHE[0] == cache_key:
        return _EMBEDDINGS_CACHE[1]

    google_api_key = config.get(env_keys.GOOGLE_API_KEY, "")
    primary_emb = _resolve_provider("GoogleGenerativeAIEmbeddings")(
        model="models/gemini-embedding-2",
        api_key=google_api_key,
        output_dimensionality=EMBEDDING_DIMENSIONS,
    )

    embeddings_list = [primary_emb]

    voyage_api_key = config.get(env_keys.VOYAGE_API_KEY, "")
    if voyage_api_key and not voyage_api_key.startswith("your_"):
        embeddings_list.append(
            _resolve_provider("VoyageAIEmbeddings")(
                model="voyage-3", api_key=voyage_api_key, output_dimension=EMBEDDING_DIMENSIONS
            )
        )

    jina_api_key = config.get(env_keys.JINA_API_KEY, "")
    if jina_api_key and not jina_api_key.startswith("your_"):
        embeddings_list.append(
            _resolve_provider("JinaEmbeddings")(
                model="jina-embeddings-v3",
                jina_api_key=jina_api_key,
                model_kwargs={"dimensions": EMBEDDING_DIMENSIONS},
            )
        )

    if len(embeddings_list) > 1:
        result = FallbackEmbeddings(embeddings_list)
    else:
        result = primary_emb
    _EMBEDDINGS_CACHE = (cache_key, result)
    return result


def is_vision_supported(llm=None, model_name: str | None = None) -> bool:
    """Determine whether an LLM or model identifier supports image/vision processing.

    Per Map #559 Decision 15 & 16:
    Vision-capable models include Gemini (gemini-*), GPT-4o, Claude 3/3.5, and vision-tuned models.
    Text-only models return False.
    """
    if model_name:
        mn = str(model_name).lower()
    elif llm is not None:
        target = llm
        if hasattr(llm, "first"):
            target = llm.first
        mn = str(getattr(target, "model", getattr(target, "model_name", str(target)))).lower()
    else:
        try:
            target = get_llm()
            if hasattr(target, "first"):
                target = target.first
            mn = str(getattr(target, "model", getattr(target, "model_name", str(target)))).lower()
        except Exception:  # noqa: BLE001
            return False

    # Check known vision-capable model identifiers
    vision_keywords = ["gemini", "gpt-4o", "gpt-4-vision", "claude-3", "llava", "vision"]
    if any(k in mn for k in vision_keywords):
        return True

    # Known text-only model identifiers
    text_only_keywords = ["nemotron", "mixtral", "command-a", "command-r", "gpt-oss", "deepseek-r1"]
    if any(k in mn for k in text_only_keywords):
        return False

    # Default to False for text-only safety
    return False
