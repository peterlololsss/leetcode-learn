class NumMatrix:
    def __init__(self, matrix):
        for r in range(len(matrix)):
            for c in range(len(matrix[0])):
                if r > 0:
                    matrix[r][c] += matrix[r - 1][c]
                if c > 0:
                    matrix[r][c] += matrix[r][c - 1]
                if r > 0 and c > 0:
                    matrix[r][c] -= matrix[r - 1][c - 1]
        self.acc = matrix

    def sumRegion(self, r1, c1, r2, c2):
        total = self.acc[r2][c2]
        if r1 > 0:
            total -= self.acc[r1 - 1][c2]
        if c1 > 0:
            total -= self.acc[r2][c1 - 1]
        if r1 > 0 and c1 > 0:
            total += self.acc[r1 - 1][c1 - 1]
        return total
