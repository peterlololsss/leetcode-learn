class Solution:
    def minEatingSpeed(self, piles, h):
        left, right = 1, max(piles)
        while left < right:
            m = (left + right) >> 1
            hours = sum((p + m - 1) // m for p in piles)
            if hours <= h:
                right = m
            else:
                left = m + 1
        return left
