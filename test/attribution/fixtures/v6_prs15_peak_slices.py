class Solution:
    def trap(self, height: List[int]) -> int:
        peak = height.index(max(height))
        ans = 0
        cur = 0
        for h in height[:peak]:
            if h > cur:
                cur = h
            ans += cur - h
        cur = 0
        for h in reversed(height[peak + 1:]):
            if h > cur:
                cur = h
            ans += cur - h
        return ans
