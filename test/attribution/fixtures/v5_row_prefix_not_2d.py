class NumMatrix:
    def __init__(self, matrix):
        self.rows = []
        for row in matrix:
            p = [0] * (len(row) + 1)
            for j in range(len(row)):
                p[j + 1] = p[j] + row[j]
            self.rows.append(p)

    def sumRegion(self, r1, c1, r2, c2):
        total = 0
        for r in range(r1, r2 + 1):
            total += self.rows[r][c2 + 1] - self.rows[r][c1]
        return total
