"""Lazy SDK model class. Import only after optional career dependencies are installed."""
from openai import Timeout
from langchain_openai import ChatOpenAI
_WORKER_SETTINGS=None


class CareerChatModel(ChatOpenAI):
    def __init__(self, **kwargs):
        if _WORKER_SETTINGS is not None:
            kwargs.update(_WORKER_SETTINGS)
        else:
            from services.llm import LLMTier, _get_api_key, _get_base_url, _get_model, is_global_enabled
            if not is_global_enabled():
                raise RuntimeError('AI 功能未启用')
            kwargs.update(api_key=_get_api_key(LLMTier.STRONG), base_url=_get_base_url(LLMTier.STRONG),
                          model=_get_model(LLMTier.STRONG), timeout=45, max_retries=0)
        # Establishing a connection should not consume the model's full generation
        # timeout. Let the transport try another resolved address if one stalls.
        seconds = kwargs.get('timeout', 45)
        if isinstance(seconds, (int, float)):
            kwargs['timeout'] = Timeout(seconds, connect=min(4, seconds))
        super().__init__(**kwargs)
