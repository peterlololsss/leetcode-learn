class Solution:
    def twoSum(self, nums, target):
        where = {}
        for i, x in enumerate(nums):
            if target - x in where:
                return [where[target - x], i]
            where[x] = i
        return []
