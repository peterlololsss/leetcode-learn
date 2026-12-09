class Solution:
    def longestPalindrome(self, s):
        n = len(s)
        pal = [[False] * n for _ in range(n)]
        lo, size = 0, 1
        for i in range(n):
            pal[i][i] = True
        for length in range(2, n + 1):
            for i in range(n - length + 1):
                j = i + length - 1
                if s[i] == s[j] and (length == 2 or pal[i + 1][j - 1]):
                    pal[i][j] = True
                    if length > size:
                        lo, size = i, length
        return s[lo:lo + size]
