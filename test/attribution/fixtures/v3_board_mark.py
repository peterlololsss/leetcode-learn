class Solution:
    def exist(self, board, word):
        rows, cols = len(board), len(board[0])

        def walk(r, c, k):
            if k == len(word):
                return True
            if r < 0 or c < 0 or r >= rows or c >= cols or board[r][c] != word[k]:
                return False
            keep = board[r][c]
            board[r][c] = "#"
            found = walk(r + 1, c, k + 1) or walk(r - 1, c, k + 1) or walk(r, c + 1, k + 1) or walk(r, c - 1, k + 1)
            board[r][c] = keep
            return found

        return any(walk(r, c, 0) for r in range(rows) for c in range(cols))
