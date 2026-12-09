class Solution:
    def sortArray(self, nums):
        return self._sort(nums)

    def _sort(self, a):
        if len(a) <= 1:
            return a
        mid = len(a) // 2
        return self._merge(self._sort(a[:mid]), self._sort(a[mid:]))

    def _merge(self, x, y):
        out = []
        i = j = 0
        while i < len(x) and j < len(y):
            if x[i] <= y[j]:
                out.append(x[i])
                i += 1
            else:
                out.append(y[j])
                j += 1
        out.extend(x[i:])
        out.extend(y[j:])
        return out
