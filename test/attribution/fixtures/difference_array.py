class Solution:
    def carPooling(self, trips, capacity):
        delta = [0] * 1002
        for people, start, end in trips:
            delta[start] += people
            delta[end] -= people
        for i in range(1, len(delta)):
            delta[i] += delta[i - 1]
            if delta[i] > capacity:
                return False
        return delta[0] <= capacity
