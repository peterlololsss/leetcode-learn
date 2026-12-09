class Solution:
    def trap(self, height: List[int]) -> int:
        n = len(height)
        peak = 0
        for i in range(n):
            if height[i] > height[peak]:
                peak = i
        water = 0
        left_max = 0
        for i in range(peak):
            if height[i] > left_max:
                left_max = height[i]
            else:
                water += left_max - height[i]
        right_max = 0
        for i in range(n - 1, peak, -1):
            if height[i] > right_max:
                right_max = height[i]
            else:
                water += right_max - height[i]
        return water
