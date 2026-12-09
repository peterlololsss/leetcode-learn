from collections import Counter


class Solution:
    def checkInclusion(self, s1, s2):
        want = Counter(s1)
        m = len(s1)
        for i in range(len(s2) - m + 1):
            piece = s2[i:i + m]
            if Counter(piece) == want:
                return True
        return False
