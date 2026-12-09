class Solution:
    def trap(self, height: List[int]) -> int:
        if not height:
            return 0
        peak = height.index(max(height))
        ans = 0
        cur = 0
        for i in range(peak):
            cur = max(cur, height[i])
            ans += cur - height[i]
        cur = 0
        for i in range(len(height) - 1, peak, -1):
            cur = max(cur, height[i])
            ans += cur - height[i]
        return ans
