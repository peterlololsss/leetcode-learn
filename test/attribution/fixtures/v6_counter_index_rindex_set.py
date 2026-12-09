class Solution:
    def firstUniqChar(self, s: str) -> int:
        best = -1
        for c in set(s):
            i = s.index(c)
            if i == s.rindex(c) and (best == -1 or i < best):
                best = i
        return best
