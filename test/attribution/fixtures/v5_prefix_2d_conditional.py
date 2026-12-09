class Solution:
    def matrixBlockSum(self, mat, k):
        m, n = len(mat), len(mat[0])
        acc = [row[:] for row in mat]
        for i in range(m):
            for j in range(n):
                acc[i][j] += (acc[i - 1][j] if i else 0) + (acc[i][j - 1] if j else 0) \
                    - (acc[i - 1][j - 1] if i and j else 0)
        return acc
