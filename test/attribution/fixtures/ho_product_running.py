class Solution:
    def productExceptSelf(self, nums):
        n = len(nums)
        ans = [1] * n
        run = 1
        for i in range(n):
            ans[i] = run
            run *= nums[i]
        run = 1
        for i in reversed(range(n)):
            ans[i] *= run
            run *= nums[i]
        return ans
