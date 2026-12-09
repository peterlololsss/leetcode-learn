class Solution:
    def pivotIndex(self, nums):
        pre = [0]
        for x in nums:
            pre.append(pre[-1] + x)
        total = pre[-1]
        for i in range(len(nums)):
            if pre[i] == total - pre[i + 1]:
                return i
        return -1
