class Solution:
    def firstUniqChar(self, s: str) -> int:
        for i, c in enumerate(s):
            if s.find(c) == s.rfind(c):
                return i
        return -1
