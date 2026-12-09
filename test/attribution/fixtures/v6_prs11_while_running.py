class Solution:
    def productExceptSelf(self, nums: List[int]) -> List[int]:
        n = len(nums)
        res = [1] * n
        pre = 1
        i = 0
        while i < n:
            res[i] = pre
            pre *= nums[i]
            i += 1
        suf = 1
        i = n - 1
        while i >= 0:
            res[i] *= suf
            suf *= nums[i]
            i -= 1
        return res
