class Solution:
    def containsNearbyDuplicate(self, nums, k):
        inside = set()
        for i, x in enumerate(nums):
            if x in inside:
                return True
            inside.add(x)
            if i >= k:
                inside.discard(nums[i - k])
        return False
