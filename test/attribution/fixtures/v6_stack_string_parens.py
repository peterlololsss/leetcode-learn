class Solution:
    def isValid(self, s: str) -> bool:
        match = {")": "(", "]": "[", "}": "{"}
        st = ""
        for ch in s:
            if ch in match:
                if not st or st[-1] != match[ch]:
                    return False
                st = st[:-1]
            else:
                st += ch
        return not st
