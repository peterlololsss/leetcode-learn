from typing import List
class Solution:
    def trap(self, height: List[int]) -> int:
        n = len(height)
        if not n:
            return 0
        lmax = height[:]
        rmax = height[:]
        for i in range(1, n):
            lmax[i] = max(lmax[i - 1], height[i])
        for i in range(n - 2, -1, -1):
            rmax[i] = max(rmax[i + 1], height[i])
        return sum(min(a, b) - h for a, b, h in zip(lmax, rmax, height))
