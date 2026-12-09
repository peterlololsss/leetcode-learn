import bisect


class Solution:
    def countSmaller(self, nums):
        seen = []
        out = []
        for x in reversed(nums):
            pos = bisect.bisect_left(seen, x)
            out.append(pos)
            seen.insert(pos, x)
        return out[::-1]
