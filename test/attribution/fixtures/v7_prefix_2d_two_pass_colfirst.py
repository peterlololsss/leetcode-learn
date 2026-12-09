class NumMatrix:
    def __init__(self, matrix):
        m, n = len(matrix), len(matrix[0])
        S = [[0] * (n + 1) for _ in range(m + 1)]
        for i in range(m):
            for j in range(n):
                S[i + 1][j + 1] = S[i][j + 1] + matrix[i][j]
        for i in range(1, m + 1):
            for j in range(1, n + 1):
                S[i][j] += S[i][j - 1]
        self.S = S
    def sumRegion(self, r1, c1, r2, c2):
        S = self.S
        return S[r2 + 1][c2 + 1] - S[r1][c2 + 1] - S[r2 + 1][c1] + S[r1][c1]
