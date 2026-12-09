class Solution:
    def maxArea(self, height):
        lo, hi = 0, len(height) - 1
        best = 0
        while lo < hi:
            h = min(height[lo], height[hi])
            best = max(best, h * (hi - lo))
            while lo < hi and height[lo] <= h:
                lo += 1
            while lo < hi and height[hi] <= h:
                hi -= 1
        return best
