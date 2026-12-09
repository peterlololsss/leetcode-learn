from collections import Counter


class Solution:
    def checkInclusion(self, s1, s2):
        want = Counter(s1)
        lo, hi = 0, len(s1)
        while hi <= len(s2):
            if Counter(s2[lo:hi]) == want:
                return True
            lo += 1
            hi += 1
        return False
