class Solution:
    def corpFlightBookings(self, bookings, n):
        opens, closes, out = ([0] * n for _ in range(3))
        for first, last, k in bookings:
            opens[first - 1] += k
            closes[last - 1] += k
        cur = 0
        for i in range(n):
            cur += opens[i]
            out[i] = cur
            cur -= closes[i]
        return out
