class Solution:
    def numIslands(self, grid):
        m, n = len(grid), len(grid[0])
        count = 0
        for i in range(m):
            for j in range(n):
                if grid[i][j] != "1":
                    continue
                count += 1
                todo = [(i, j)]
                grid[i][j] = "0"
                while todo:
                    r, c = todo.pop()
                    for rr, cc in ((r + 1, c), (r - 1, c), (r, c + 1), (r, c - 1)):
                        if 0 <= rr < m and 0 <= cc < n and grid[rr][cc] == "1":
                            grid[rr][cc] = "0"
                            todo.append((rr, cc))
        return count
