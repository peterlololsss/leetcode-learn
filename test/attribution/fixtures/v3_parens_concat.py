class Solution:
    def generateParenthesis(self, n):
        out = []

        def grow(s, opened, closed):
            if len(s) == 2 * n:
                out.append(s)
                return
            if opened < n:
                grow(s + "(", opened + 1, closed)
            if closed < opened:
                grow(s + ")", opened, closed + 1)

        grow("", 0, 0)
        return out
