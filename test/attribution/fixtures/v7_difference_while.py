class Solution:
    def carPooling(self, trips, capacity):
        D = [0] * 1001
        for num, f, t in trips:
            D[f] += num
            D[t] -= num
        load = 0
        i = 0
        while i < 1001:
            load += D[i]
            if load > capacity:
                return False
            i += 1
        return True
