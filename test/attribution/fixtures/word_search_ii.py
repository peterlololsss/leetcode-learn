class Node:
    __slots__ = ("next", "word")

    def __init__(self):
        self.next = {}
        self.word = None


class Solution:
    def findWords(self, board, words):
        root = Node()
        for w in words:
            cur = root
            for ch in w:
                if ch not in cur.next:
                    cur.next[ch] = Node()
                cur = cur.next[ch]
            cur.word = w
        rows, cols = len(board), len(board[0])
        found = []

        def explore(r, c, node):
            ch = board[r][c]
            nxt = node.next.get(ch)
            if nxt is None:
                return
            if nxt.word:
                found.append(nxt.word)
                nxt.word = None
            board[r][c] = "#"
            for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                rr, cc = r + dr, c + dc
                if 0 <= rr < rows and 0 <= cc < cols and board[rr][cc] != "#":
                    explore(rr, cc, nxt)
            board[r][c] = ch

        for r in range(rows):
            for c in range(cols):
                explore(r, c, root)
        return found
