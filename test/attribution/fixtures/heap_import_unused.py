import heapq
from collections import deque


class Solution:
    def findKthLargest(self, nums, k):
        nums.sort()
        return nums[-k]
