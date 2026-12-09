class Solution:
    def trap(self, height: List[int]) -> int:
        n = len(height)
        left = [0] * n
        right = [0] * n
        left[0] = height[0]
        i = 1
        while i < n:
            left[i] = max(left[i - 1], height[i])
            i += 1
        right[n - 1] = height[n - 1]
        i = n - 2
        while i >= 0:
            right[i] = max(right[i + 1], height[i])
            i -= 1
        total = 0
        i = 0
        while i < n:
            total += min(left[i], right[i]) - height[i]
            i += 1
        return total
