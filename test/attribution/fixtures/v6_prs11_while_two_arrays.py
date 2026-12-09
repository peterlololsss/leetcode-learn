class Solution:
    def productExceptSelf(self, nums: List[int]) -> List[int]:
        n = len(nums)
        left = [1] * n
        right = [1] * n
        i = 1
        while i < n:
            left[i] = left[i - 1] * nums[i - 1]
            i += 1
        i = n - 2
        while i >= 0:
            right[i] = right[i + 1] * nums[i + 1]
            i -= 1
        return [left[k] * right[k] for k in range(n)]
