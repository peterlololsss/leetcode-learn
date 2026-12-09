class Solution:
    def characterReplacement(self, s: str, k: int) -> int:
        freq = {}
        left = 0
        top = 0
        for right in range(len(s)):
            freq[s[right]] = freq.get(s[right], 0) + 1
            top = max(top, freq[s[right]])
            if right - left + 1 - top > k:
                freq[s[left]] -= 1
                left += 1
        return len(s) - left
