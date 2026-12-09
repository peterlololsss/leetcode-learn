class Solution:
    def removeDuplicates(self, nums):
        write = read = 0
        while read < len(nums):
            v = nums[read]
            while read < len(nums) and nums[read] == v:
                read += 1
            nums[write] = v
            write += 1
        return write
