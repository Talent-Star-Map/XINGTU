"""Single read-only snapshot of public data per worker.

Never put identity, private inputs, sessions or mutable response builders here.
Readers of the same source share one refresh, including its error. Expiration is
measured from completion. A failed refresh never extends the previous result.
"""
from concurrent.futures import Future
from threading import Lock
from time import monotonic
from typing import Callable, Generic, TypeVar

T = TypeVar('T')


class PublicSnapshot(Generic[T]):
    def __init__(self, ttl: float):
        self._ttl = ttl
        self._lock = Lock()
        self._pending: Future[T] | None = None
        self._result: T | None = None
        self._deadline = 0.0

    def peek(self) -> T | None:
        """A narrower query may reuse an existing snapshot without starting a full scan."""
        with self._lock:
            return self._result if monotonic() < self._deadline else None

    def get(self, load: Callable[[], T]) -> T:
        with self._lock:
            if self._result is not None and monotonic() < self._deadline:
                return self._result
            owner = self._pending is None
            if owner:
                self._pending = Future()
            pending = self._pending
        if not owner:
            return pending.result()
        try:
            value = load()
        except BaseException as exc:
            with self._lock:
                self._pending = None
            pending.set_exception(exc)
            raise
        with self._lock:
            self._result = value
            self._deadline = monotonic() + self._ttl
            self._pending = None
        pending.set_result(value)
        return value
