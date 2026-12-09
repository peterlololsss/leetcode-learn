class Solution:
    def maxProfitView(self, prices):
        low = [0] * len(prices)
        cheapest = float("inf")
        for i in range(len(prices)):
            if prices[i] < cheapest:
                cheapest = prices[i]
            low[i] = cheapest
        return max(p - m for p, m in zip(prices, low))
