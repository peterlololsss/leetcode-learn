class Solution:
    def rob(self, nums):
        memo = [-1] * len(nums)

        def f(i):
            if i >= len(nums):
                return 0
            if memo[i] != -1:
                return memo[i]
            memo[i] = max(f(i + 1), nums[i] + f(i + 2))
            return memo[i]

        return f(0)
