class Solution:
    def characterReplacement(self, s, k):
        count = {}
        lo = 0
        best = 0
        for hi in range(len(s)):
            count[s[hi]] = count.get(s[hi], 0) + 1
            while (hi - lo + 1) - max(count[c] for c in count) > k:
                count[s[lo]] -= 1
                lo += 1
            best = max(best, hi - lo + 1)
        return best
