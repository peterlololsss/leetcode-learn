class Solution:
    def productExceptSelf(self, nums: List[int]) -> List[int]:
        n = len(nums)
        res = [1] * n
        i = 1
        while i < n:
            res[i] = res[i - 1] * nums[i - 1]
            i += 1
        suffix = 1
        i = n - 1
        while i >= 0:
            res[i] = res[i] * suffix
            suffix = suffix * nums[i]
            i -= 1
        return res
