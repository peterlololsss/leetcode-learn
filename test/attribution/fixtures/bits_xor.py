class Solution:
    def singleNumber(self, nums):
        acc = 0
        for x in nums:
            acc ^= x
        return acc
