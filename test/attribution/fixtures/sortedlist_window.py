from sortedcontainers import SortedList


class Solution:
    def containsNearbyAlmostDuplicate(self, nums, indexDiff, valueDiff):
        window = SortedList()
        for i, x in enumerate(nums):
            if i > indexDiff:
                window.remove(nums[i - indexDiff - 1])
            pos = window.bisect_left(x - valueDiff)
            if pos < len(window) and window[pos] <= x + valueDiff:
                return True
            window.add(x)
        return False
