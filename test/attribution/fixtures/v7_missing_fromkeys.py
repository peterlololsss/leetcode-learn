class Solution:
    def missingNumber(self, nums):
        present = dict.fromkeys(nums)
        for v in sorted(range(len(nums) + 1)):
            if v not in present:
                return v
        return -1
