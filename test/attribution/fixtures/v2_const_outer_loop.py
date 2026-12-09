class Solution:
    def totalHammingDistance(self, nums):
        total = 0
        for b in range(32):
            ones = 0
            for x in nums:
                ones += (x >> b) & 1
            total += ones * (len(nums) - ones)
        return total
