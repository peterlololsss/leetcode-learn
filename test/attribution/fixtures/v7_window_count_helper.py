class Solution:
    def characterReplacement(self, s: str, k: int) -> int:
        counts = [0] * 26
        lo = 0
        best = 0
        for hi in range(len(s)):
            self._add(counts, s[hi])
            while (hi - lo + 1) - max(counts) > k:
                self._remove(counts, s[lo])
                lo += 1
            best = max(best, hi - lo + 1)
        return best

    def _add(self, counts, ch):
        counts[ord(ch) - 65] += 1

    def _remove(self, counts, ch):
        counts[ord(ch) - 65] -= 1
