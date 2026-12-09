class Solution:
    def findLengthOfLCIS(self, nums):
        start = 0
        best = 0
        for i in range(len(nums)):
            if i and nums[i] <= nums[i - 1]:
                start = i
            best = max(best, i - start + 1)
        return best
