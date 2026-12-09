class Solution:
    def canPartition(self, nums):
        total = sum(nums)
        if total % 2:
            return False
        goal = total // 2
        can = [True] + [False] * goal
        for x in nums:
            for s in range(goal, x - 1, -1):
                can[s] |= can[s - x]
        return can[goal]
