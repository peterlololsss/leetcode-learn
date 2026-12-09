class Solution:
    def numPairsDivisibleBy60(self, time: List[int]) -> int:
        rem = [0] * 60
        for t in time:
            rem[t % 60] += 1
        ans = rem[0] * (rem[0] - 1) // 2 + rem[30] * (rem[30] - 1) // 2
        i, j = 1, 59
        while i < j:
            ans += rem[i] * rem[j]
            i += 1
            j -= 1
        return ans
