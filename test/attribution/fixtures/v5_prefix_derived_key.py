class Solution:
    def findMaxLength(self, nums):
        first = {0: -1}
        ones = zeros = 0
        best = 0
        for i, x in enumerate(nums):
            if x == 1:
                ones += 1
            else:
                zeros += 1
            gap = ones - zeros
            if gap in first:
                best = max(best, i - first[gap])
            else:
                first[gap] = i
        return best
