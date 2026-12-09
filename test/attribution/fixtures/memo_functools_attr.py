import functools


class Solution:
    def longestCommonSubsequence(self, a: str, b: str) -> int:
        @functools.cache
        def f(i, j):
            if i == len(a) or j == len(b):
                return 0
            if a[i] == b[j]:
                return 1 + f(i + 1, j + 1)
            return max(f(i + 1, j), f(i, j + 1))

        return f(0, 0)
