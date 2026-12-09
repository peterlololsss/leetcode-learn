class Solution:
    def findMaxLength(self, nums):
        first = {0: -1}
        bal = 0
        best = 0
        for i, x in enumerate(nums):
            bal += 1 if x else -1
            best = max(best, i - first.setdefault(bal, i))
        return best
