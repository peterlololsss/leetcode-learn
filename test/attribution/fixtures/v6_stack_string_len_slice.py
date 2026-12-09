class Solution:
    def removeStars(self, s: str) -> str:
        out = ''
        for i in range(len(s)):
            if s[i] != '*':
                out = out + s[i]
            else:
                out = out[:len(out) - 1]
        return out
