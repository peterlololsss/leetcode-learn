class NumArray:
    def __init__(self, nums):
        self.nums = nums
    def sumRange(self, left, right):
        s = 0
        for i in range(left, right + 1):
            s += self.nums[i]
        return s
