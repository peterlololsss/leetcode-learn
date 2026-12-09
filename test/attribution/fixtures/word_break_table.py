class Solution:
    def wordBreak(self, s: str, wordDict) -> bool:
        words = set(wordDict)
        ok = [False] * (len(s) + 1)
        ok[0] = True
        for end in range(1, len(s) + 1):
            for start in range(end):
                if ok[start] and s[start:end] in words:
                    ok[end] = True
                    break
        return ok[-1]
