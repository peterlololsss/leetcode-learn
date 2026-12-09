from typing import List
class Solution:
    def trap(self, height: List[int]) -> int:
        if not height:
            return 0
        peak = height.index(max(height))
        ans = 0
        top = 0
        for i in range(peak):
            if height[i] > top:
                top = height[i]
            else:
                ans += top - height[i]
        top = 0
        for i in range(len(height) - 1, peak, -1):
            if height[i] > top:
                top = height[i]
            else:
                ans += top - height[i]
        return ans
