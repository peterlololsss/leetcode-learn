from itertools import accumulate
class NumMatrix:
    def __init__(self, matrix):
        self.P = [list(accumulate(row)) for row in matrix]
        for i in range(1, len(self.P)):
            for j in range(len(self.P[0])):
                self.P[i][j] += self.P[i - 1][j]
    def sumRegion(self, r1, c1, r2, c2):
        P = self.P
        def g(r, c):
            return P[r][c] if r >= 0 and c >= 0 else 0
        return g(r2, c2) - g(r1 - 1, c2) - g(r2, c1 - 1) + g(r1 - 1, c1 - 1)
