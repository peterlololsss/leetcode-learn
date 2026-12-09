class Solution:
    def carPooling(self, trips, capacity):
        delta = [0] * 1001
        for people, start, end in trips:
            delta[start] = delta[start] + people
            delta[end] = delta[end] - people
        for change in delta:
            capacity -= change
            if capacity < 0:
                return False
        return True
