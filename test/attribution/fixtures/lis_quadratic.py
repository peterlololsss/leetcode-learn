class Solution:
    def lengthOfLIS(self, nums):
        n = len(nums)
        best = [1] * n
        for i in range(n):
            for j in range(i):
                if nums[j] < nums[i]:
                    best[i] = max(best[i], best[j] + 1)
        return max(best)
