class Solution:
    def carPooling(self, trips, capacity):
        D = [0] * 1001
        for num, f, t in trips:
            D[f] += num
            D[t] -= num
        load = 0
        for i, x in enumerate(D):
            load += x
            if load > capacity:
                return False
        return True
