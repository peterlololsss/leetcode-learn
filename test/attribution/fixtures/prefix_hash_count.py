from collections import defaultdict


class Solution:
    def subarraySum(self, nums, k):
        seen = defaultdict(int)
        seen[0] = 1
        running = 0
        ans = 0
        for x in nums:
            running += x
            ans += seen[running - k]
            seen[running] += 1
        return ans
