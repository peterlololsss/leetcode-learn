from collections import defaultdict
class Solution:
    def carPooling(self, trips, capacity):
        D = defaultdict(int)
        for num, f, t in trips:
            D[f] += num
            D[t] -= num
        keys = sorted(D)
        load = 0
        for j in range(len(keys)):
            load += D[keys[j]]
            if load > capacity:
                return False
        return True
