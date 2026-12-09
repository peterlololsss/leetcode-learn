class Solution:
    def maxSatisfied(self, customers, grumpy, minutes):
        n = len(customers)
        base = sum(c for c, g in zip(customers, grumpy) if not g)
        cur = sum(customers[i] * grumpy[i] for i in range(minutes))
        best = cur
        for start in range(1, n - minutes + 1):
            end = start + minutes - 1
            cur += customers[end] * grumpy[end] - customers[start - 1] * grumpy[start - 1]
            best = max(best, cur)
        return base + best
