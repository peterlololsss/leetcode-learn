class Solution:
    def countPairs(self, nums, target):
        total = 0
        for i in range(len(nums)):
            total += self._later_smaller(nums, i, target)
        return total

    def _later_smaller(self, nums, i, target):
        c = 0
        for j in range(i + 1, len(nums)):
            if nums[i] + nums[j] < target:
                c += 1
        return c
