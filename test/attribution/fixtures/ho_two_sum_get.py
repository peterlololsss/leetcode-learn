class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        idx = dict()
        for i in range(len(nums)):
            j = idx.get(target - nums[i])
            if j is not None:
                return [j, i]
            idx[nums[i]] = i
