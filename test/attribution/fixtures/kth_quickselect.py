import random


class Solution:
    def findKthLargest(self, nums, k):
        target = len(nums) - k
        lo, hi = 0, len(nums) - 1
        while True:
            p = random.randint(lo, hi)
            nums[p], nums[hi] = nums[hi], nums[p]
            pivot = nums[hi]
            store = lo
            for i in range(lo, hi):
                if nums[i] < pivot:
                    nums[store], nums[i] = nums[i], nums[store]
                    store += 1
            nums[store], nums[hi] = nums[hi], nums[store]
            if store == target:
                return nums[store]
            if store < target:
                lo = store + 1
            else:
                hi = store - 1
