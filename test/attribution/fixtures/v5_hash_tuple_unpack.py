class Solution:
    def subarraySum(self, nums, k):
        total, run, seen = 0, 0, {0: 1}
        for x in nums:
            run += x
            total += seen.get(run - k, 0)
            seen[run] = seen.get(run, 0) + 1
        return total
