class Solution:
    def corpFlightBookings(self, bookings, n):
        seats = [0] * (n + 1)
        for first, last, k in bookings:
            seats[first - 1] += k
            seats[last] -= k
        seats.pop()
        run = seats[0]
        for i in range(1, n):
            run = seats[i] = run + seats[i]
        return seats
