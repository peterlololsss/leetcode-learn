class Solution:
    def findWinners(self, matches):
        n = max(max(w, l) for w, l in matches)
        loss = [0] * (n + 1)
        seen = [0] * (n + 1)
        for w, l in matches:
            seen[w] = 1
            seen[l] = 1
            loss[l] += 1
        zero = [p for p in range(n + 1) if seen[p] and loss[p] == 0]
        one = [p for p in range(n + 1) if loss[p] == 1]
        return [zero, one]
