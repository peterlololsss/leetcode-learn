class Solution:
    def answerQueries(self, nums, queries):
        nums.sort()
        pre = [0]
        for x in nums:
            pre.append(pre[-1] + x)
        return [self._upper(pre, q) - 1 for q in queries]

    def _upper(self, arr, q):
        lo, hi = 0, len(arr)
        while lo < hi:
            mid = (lo + hi) // 2
            if arr[mid] <= q:
                lo = mid + 1
            else:
                hi = mid
        return lo
