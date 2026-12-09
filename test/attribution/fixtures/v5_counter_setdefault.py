class Solution:
    def singleNumber(self, nums):
        tally = {}
        for x in nums:
            tally[x] = tally.setdefault(x, 0) + 1
        for x in tally:
            if tally[x] == 1:
                return x
