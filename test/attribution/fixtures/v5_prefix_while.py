class Solution:
    def productExceptSelf(self, nums):
        n = len(nums)
        out = [1] * n
        i = 1
        while i < n:
            out[i] = out[i - 1] * nums[i - 1]
            i += 1
        right = 1
        i = n - 1
        while i >= 0:
            out[i] = out[i] * right
            right = right * nums[i]
            i -= 1
        return out
