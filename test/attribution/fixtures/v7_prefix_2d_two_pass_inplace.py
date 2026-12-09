class NumMatrix:
    def __init__(self, matrix):
        m, n = len(matrix), len(matrix[0])
        for i in range(m):
            for j in range(1, n):
                matrix[i][j] += matrix[i][j - 1]
        for i in range(1, m):
            for j in range(n):
                matrix[i][j] += matrix[i - 1][j]
        self.P = matrix
    def sumRegion(self, r1, c1, r2, c2):
        P = self.P
        def g(r, c):
            return P[r][c] if r >= 0 and c >= 0 else 0
        return g(r2, c2) - g(r1 - 1, c2) - g(r2, c1 - 1) + g(r1 - 1, c1 - 1)
