class Solution:
    def subsets(self, nums):
        n = len(nums)
        out = []
        for mask in range(1 << n):
            out.append([nums[i] for i in range(n) if mask >> i & 1])
        return out
