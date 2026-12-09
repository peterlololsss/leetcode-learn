from functools import lru_cache


class Solution:
    def rob(self, nums):
        @lru_cache(maxsize=None)
        def best(i):
            if i >= len(nums):
                return 0
            return max(best(i + 1), nums[i] + best(i + 2))

        return best(0)
