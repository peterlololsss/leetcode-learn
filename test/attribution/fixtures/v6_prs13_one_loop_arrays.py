from typing import List
class Solution:
    def trap(self, height: List[int]) -> int:
        n = len(height)
        if n < 3:
            return 0
        L = height[:]
        R = height[:]
        for i in range(1, n):
            L[i] = max(L[i - 1], height[i])
            R[n - 1 - i] = max(R[n - i], height[n - 1 - i])
        ans = 0
        for i in range(n):
            ans += min(L[i], R[i]) - height[i]
        return ans
