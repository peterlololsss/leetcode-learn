class Solution:
    def subarraySum(self, nums, k):
        for i in range(1, len(nums)):
            nums[i] += nums[i - 1]
        seen = {0: 1}
        count = 0
        for p in nums:
            count += seen.get(p - k, 0)
            seen[p] = seen.get(p, 0) + 1
        return count
