class Solution:
    def removeStars(self, s: str) -> str:
        st = []
        for ch in s:
            if ch == "*":
                st = st[:len(st) - 1]
            else:
                st.append(ch)
        return "".join(st)
