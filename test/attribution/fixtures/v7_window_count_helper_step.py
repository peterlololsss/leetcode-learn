class Solution:
    def characterReplacement(self, s, k):
        freq = [0] * 26
        left = best = 0
        for right, ch in enumerate(s):
            self._update(freq, ch, 1)
            while right - left + 1 - max(freq) > k:
                self._update(freq, s[left], -1)
                left += 1
            best = max(best, right - left + 1)
        return best

    def _update(self, freq, ch, step):
        freq[ord(ch) - ord('A')] += step
