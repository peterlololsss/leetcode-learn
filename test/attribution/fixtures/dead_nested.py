class Solution:
    def isAnagram(self, s: str, t: str) -> bool:
        def old_way(a, b):
            seen = {}
            for ch in a:
                seen[ch] = seen.get(ch, 0) + 1
            return seen

        return sorted(s) == sorted(t)
