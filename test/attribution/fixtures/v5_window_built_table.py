class Solution:
    def maxSatisfied(self, customers, grumpy, minutes):
        lost = [c * g for c, g in zip(customers, grumpy)]
        base = sum(customers) - sum(lost)
        cur = best = 0
        for i in range(len(lost)):
            cur += lost[i]
            if i >= minutes:
                cur -= lost[i - minutes]
            best = max(best, cur)
        return base + best
