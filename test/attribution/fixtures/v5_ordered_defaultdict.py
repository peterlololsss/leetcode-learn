from collections import defaultdict
from sortedcontainers import SortedDict


class TimeMap:
    def __init__(self):
        self.store = defaultdict(SortedDict)

    def set(self, key, value, timestamp):
        self.store[key][timestamp] = value

    def get(self, key, timestamp):
        versions = self.store[key]
        i = versions.bisect_right(timestamp)
        return "" if i == 0 else versions.peekitem(i - 1)[1]
