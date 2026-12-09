class Solution:
    def climbStairs(self, n: int) -> int:
        return self._ways(n, {})

    def _ways(self, n, cache):
        if n <= 1:
            return 1
        if n in cache:
            return cache[n]
        cache[n] = self._ways(n - 1, cache) + self._ways(n - 2, cache)
        return cache[n]
