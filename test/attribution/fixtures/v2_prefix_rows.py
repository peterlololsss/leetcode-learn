class NumMatrix:
    def __init__(self, matrix):
        self.rows = [[0] for _ in matrix]
        for r, line in enumerate(matrix):
            for v in line:
                self.rows[r].append(self.rows[r][-1] + v)

    def sumRegion(self, r1, c1, r2, c2):
        return sum(self.rows[r][c2 + 1] - self.rows[r][c1] for r in range(r1, r2 + 1))
