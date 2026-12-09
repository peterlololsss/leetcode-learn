class Solution:
    def subsets(self, nums):
        res = []
        path = []

        def go(i):
            if i == len(nums):
                res.append(path[:])
                return
            path.append(nums[i])
            go(i + 1)
            path.pop()
            go(i + 1)

        go(0)
        return res
