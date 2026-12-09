from collections import Counter


def freq(s):
    return Counter(s)


class Solution:
    def canConstruct(self, ransomNote: str, magazine: str) -> bool:
        need, have = freq(ransomNote), freq(magazine)
        return all(have[c] >= k for c, k in need.items())
