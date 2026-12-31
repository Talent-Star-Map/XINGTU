"""Lazy SDK model class. Import only after optional career dependencies are installed."""
from openai import Timeout
from langchain_core.callbacks import BaseCallbackHandler
from langchain_openai import ChatOpenAI
_WORKER_SETTINGS=None


class ModelAttempts(BaseCallbackHandler):
    """Per request, capture only counts and categories before the SDK turns errors into text."""
    attempts = 0
    cause = None

    def on_chat_model_start(self, *args, **kwargs):
        self.attempts += 1
        self.cause = None

    def on_llm_error(self, error, **kwargs):
        status = getattr(error, 'status_code', None)
        if status in (401, 403):
            self.cause = 'auth'
        elif status == 402 or (status == 429 and getattr(error, 'code', None) in
                               ('insufficient_quota', 'quota_exceeded', 'billing_hard_limit_reached')):
            self.cause = 'quota'
        elif status == 429:
            self.cause = 'rate_limit'
        elif status in (408, 504) or isinstance(error, TimeoutError) or type(error).__name__ in (
                'APITimeoutError', 'OpenAITimeoutError', 'ReadTimeout', 'ConnectTimeout'):
            self.cause = 'timeout'
        elif isinstance(status, int):
            self.cause = 'upstream' if 500 <= status < 600 else 'rejected'
        elif isinstance(error, ConnectionError) or type(error).__name__ in (
                'OpenAIConnectionError', 'APIConnectionError', 'RemoteProtocolError'):
            self.cause = 'connection'
        else:
            self.cause = 'model'

    def on_llm_end(self, response, **kwargs):
        if not any(item.text.strip() for batch in response.generations for item in batch):
            self.cause = 'empty_response'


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
