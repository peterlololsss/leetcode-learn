zeros = lambda r, c: [[0] * c for _ in range(r)]


class Solution:
    def matrixBlockSum(self, mat, k):
        m, n = len(mat), len(mat[0])
        acc = zeros(m, n)

        def cell(a, b):
            v = mat[a][b]
            if a:
                v += acc[a - 1][b]
            if b:
                v += acc[a][b - 1]
            if a and b:
                v -= acc[a - 1][b - 1]
            return v

        for i in range(m):
            for j in range(n):
                acc[i][j] = cell(i, j)
        return acc
