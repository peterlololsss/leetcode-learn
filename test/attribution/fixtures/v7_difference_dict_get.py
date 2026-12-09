class Solution:
    def carPooling(self, trips, capacity):
        D = {}
        for num, f, t in trips:
            D[f] = D.get(f, 0) + num
            D[t] = D.get(t, 0) - num
        load = 0
        for i in range(1001):
            load += D.get(i, 0)
            if load > capacity:
                return False
        return True
