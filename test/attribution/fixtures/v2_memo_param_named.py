class Solution:
    def rob(self, nums):
        seen = {}
        return self._best(nums, 0, seen)

    def _best(self, nums, i, seen):
        if i >= len(nums):
            return 0
        if i in seen:
            return seen[i]
        seen[i] = max(self._best(nums, i + 1, seen), nums[i] + self._best(nums, i + 2, seen))
        return seen[i]
