class Solution:
    def firstUniqChar(self, s: str) -> int:
        letters = "abcdefghijklmnopqrstuvwxyz"
        best = len(s)
        for c in letters:
            at = s.find(c)
            if at != -1 and at == s.rfind(c):
                best = min(best, at)
        return best if best < len(s) else -1
