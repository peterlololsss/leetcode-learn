class Solution:
    def removeStars(self, s: str) -> str:
        kept = ""
        for ch in s:
            if ch == "*":
                kept = kept[:-1]
            else:
                kept += ch
        return kept
