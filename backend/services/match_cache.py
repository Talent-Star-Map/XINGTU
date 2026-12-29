"""Small, short-lived per-process results. Do not write candidate evidence to disk."""
from collections import OrderedDict
import json
from threading import Lock
from time import monotonic


class MatchCache:
    def __init__(self, capacity=128, ttl=180):
        self.capacity = capacity
        self.ttl = ttl
        self._entries = OrderedDict()
        self._lock = Lock()

    def _expire(self):
        now = monotonic()
        while self._entries and next(iter(self._entries.values()))[0] <= now:
            self._entries.popitem(last=False)

    def get(self, owner, key):
        with self._lock:
            self._expire()
            item = self._entries.get((owner, key))
        # Fresh object per reader. History IDs and cache flags belong to one request.
        return json.loads(item[1]) if item else None

    def put(self, owner, key, value):
        encoded = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()
        if len(encoded) > 64 * 1024:
            return
        with self._lock:
            self._expire()
            self._entries.pop((owner, key), None)
            self._entries[(owner, key)] = (monotonic() + self.ttl, encoded)
            if len(self._entries) > self.capacity:
                self._entries.popitem(last=False)

    def clear_user(self, owner):
        with self._lock:
            keys = [k for k in self._entries if k[0] == owner]
            for key in keys:
                del self._entries[key]
        return len(keys)
