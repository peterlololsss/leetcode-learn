class Solution:
    def maxSatisfied(self, customers, grumpy, minutes):
        n = len(customers)
        pre = [0] * (n + 1)
        for i in range(n):
            pre[i + 1] = pre[i] + customers[i] * grumpy[i]
        base = sum(c for c, g in zip(customers, grumpy) if not g)
        best = 0
        for i in range(n - minutes + 1):
            best = max(best, pre[i + minutes] - pre[i])
        return base + best
