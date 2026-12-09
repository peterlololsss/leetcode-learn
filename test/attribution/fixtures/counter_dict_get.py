class Solution:
    def singleNumber(self, nums):
        seen = {}
        for x in nums:
            seen[x] = seen.get(x, 0) + 1
        for x, c in seen.items():
            if c == 1:
                return x
