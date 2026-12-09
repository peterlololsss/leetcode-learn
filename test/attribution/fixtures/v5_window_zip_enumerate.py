class Solution:
    def maxSatisfied(self, customers, grumpy, minutes):
        base = extra = best = 0
        for i, (c, g) in enumerate(zip(customers, grumpy)):
            if g:
                extra += c
            else:
                base += c
            if i >= minutes and grumpy[i - minutes]:
                extra -= customers[i - minutes]
            best = max(best, extra)
        return base + best
