class Solution:
    def numIslands(self, grid):
        m, n = len(grid), len(grid[0])
        parent = {}

        def find(x):
            if parent[x] != x:
                parent[x] = find(parent[x])
            return parent[x]

        for i in range(m):
            for j in range(n):
                if grid[i][j] == "1":
                    parent[(i, j)] = (i, j)
        for i in range(m):
            for j in range(n):
                if grid[i][j] != "1":
                    continue
                for di, dj in ((1, 0), (0, 1)):
                    a, b = i + di, j + dj
                    if a < m and b < n and grid[a][b] == "1":
                        ra, rb = find((i, j)), find((a, b))
                        if ra != rb:
                            parent[ra] = rb
        return sum(1 for x in parent if find(x) == x)
