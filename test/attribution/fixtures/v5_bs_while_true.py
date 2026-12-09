class Solution:
    def findMin(self, nums):
        lo, hi = 0, len(nums) - 1
        while True:
            if lo >= hi:
                return nums[lo]
            mid = (lo + hi) // 2
            if nums[mid] > nums[hi]:
                lo = mid + 1
            else:
                hi = mid
