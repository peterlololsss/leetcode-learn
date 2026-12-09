class Solution:
    def isAnagram(self, s: str, t: str) -> bool:
        if len(s) != len(t):
            return False
        seen = {}
        for ch in s:
            if ch in seen:
                seen[ch] = seen[ch] + 1
            else:
                seen[ch] = 1
        for ch in t:
            if seen.get(ch, 0) == 0:
                return False
            seen[ch] = seen[ch] - 1
        return True
