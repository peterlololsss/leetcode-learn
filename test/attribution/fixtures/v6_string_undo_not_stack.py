class Solution:
    def generateParenthesis(self, n):
        res = []
        path = ""

        def go(opened, closed):
            nonlocal path
            if len(path) == 2 * n:
                res.append(path)
                return
            if opened < n:
                path += "("
                go(opened + 1, closed)
                path = path[:-1]
            if closed < opened:
                path += ")"
                go(opened, closed + 1)
                path = path[:-1]

        go(0, 0)
        return res
