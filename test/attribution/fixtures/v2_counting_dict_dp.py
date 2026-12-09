from collections import defaultdict


class Solution:
    def numSquaresWays(self, n):
        ways = defaultdict(int)
        ways[0] = 1
        for s in range(1, n + 1):
            r = 1
            while r * r <= s:
                ways[s] += ways[s - r * r]
                r += 1
        return ways[n]
