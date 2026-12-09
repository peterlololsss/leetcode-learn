class Solution:
    def trap(self, height):
        n = len(height)
        if n < 3:
            return 0
        left = height[:]
        right = list(height)
        for i in range(1, n):
            left[i] = max(left[i - 1], height[i])
        for i in range(n - 2, -1, -1):
            right[i] = max(right[i + 1], height[i])
        return sum(min(left[i], right[i]) - height[i] for i in range(n))
