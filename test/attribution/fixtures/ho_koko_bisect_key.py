class Solution:
    def minEatingSpeed(self, piles, h):
        def hours(k):
            return sum((p - 1) // k + 1 for p in piles)

        lo, hi = 1, max(piles)
        while lo <= hi:
            mid = lo + (hi - lo) // 2
            if hours(mid) <= h:
                hi = mid - 1
            else:
                lo = mid + 1
        return lo
