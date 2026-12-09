class Solution:
    def minSubArrayLen(self, target, nums):
        lo = 0
        total = 0
        ans = float("inf")
        for hi in range(len(nums)):
            total += nums[hi]
            while total >= target:
                ans = min(ans, hi - lo + 1)
                total -= nums[lo]
                lo += 1
        return 0 if ans == float("inf") else ans
