class Solution:
    def sortArray(self, nums):
        def sort(lo, hi):
            if hi - lo <= 1:
                return nums[lo:hi]
            mid = (lo + hi) // 2
            return merge(sort(lo, mid), sort(mid, hi))

        def merge(a, b):
            return sorted(a + b)

        return sort(0, len(nums))
