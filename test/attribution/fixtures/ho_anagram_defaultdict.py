from collections import defaultdict


class Solution:
    def isAnagram(self, s, t):
        c = defaultdict(int)
        for ch in s:
            c[ch] += 1
        for ch in t:
            c[ch] -= 1
        return all(v == 0 for v in c.values())
