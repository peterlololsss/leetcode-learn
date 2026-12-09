class Solution:
    def characterReplacement(self, s: str, k: int) -> int:
        counts = {}
        lo = 0
        best = 0
        def bump(ch, d):
            counts[ch] = counts.get(ch, 0) + d
        for hi in range(len(s)):
            bump(s[hi], 1)
            while (hi - lo + 1) - max(counts.values()) > k:
                bump(s[lo], -1)
                lo += 1
            best = max(best, hi - lo + 1)
        return best
