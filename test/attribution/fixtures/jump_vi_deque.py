from collections import deque


class Solution:
    def maxResult(self, nums, k):
        n = len(nums)
        score = [0] * n
        score[0] = nums[0]
        window = deque([0])
        for i in range(1, n):
            while window[0] < i - k:
                window.popleft()
            score[i] = nums[i] + score[window[0]]
            while window and score[window[-1]] <= score[i]:
                window.pop()
            window.append(i)
        return score[-1]
