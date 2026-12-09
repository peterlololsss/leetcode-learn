class Solution:
    def findMaxLength(self, nums):
        bal = [0]
        for x in nums:
            bal.append(bal[-1] + (1 if x == 1 else -1))
        where = {}
        best = 0
        for i, b in enumerate(bal):
            if b in where:
                best = max(best, i - where[b])
            else:
                where[b] = i
        return best
