class Solution:
    def lengthOfLongestSubstring(self, s):
        last = {}
        lo = hi = 0
        best = 0
        while hi < len(s):
            last[s[hi]] = last.get(s[hi], 0) + 1
            hi += 1
            while last[s[hi - 1]] > 1:
                last[s[lo]] -= 1
                lo += 1
            best = max(best, hi - lo)
        return best
