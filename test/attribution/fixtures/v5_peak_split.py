class Solution:
    def trap(self, height):
        if not height:
            return 0
        top = height.index(max(height))
        water = 0
        level = 0
        for i in range(top):
            level = max(level, height[i])
            water += level - height[i]
        level = 0
        for h in reversed(height[top + 1:]):
            level = max(level, h)
            water += level - h
        return water
