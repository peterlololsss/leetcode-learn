class Solution:
    def isValid(self, s: str) -> bool:
        pairs = {")": "(", "]": "[", "}": "{"}
        openers = {"(", "[", "{"}
        st = []
        for ch in s:
            if ch in openers:
                st.append(ch)
            elif not st or st.pop() != pairs[ch]:
                return False
        return not st
