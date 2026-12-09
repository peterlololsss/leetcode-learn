class Solution:
    def longestPalindrome(self, s: str) -> str:
        def grow(lo, hi):
            while lo >= 0 and hi < len(s) and s[lo] == s[hi]:
                lo -= 1
                hi += 1
            return lo + 1, hi

        best = (0, 1)
        for c in range(len(s)):
            for a, b in (grow(c, c), grow(c, c + 1)):
                if b - a > best[1] - best[0]:
                    best = (a, b)
        return s[best[0]:best[1]]
