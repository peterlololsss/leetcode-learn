import heapq


class Solution:
    def viaHeap(self, nums, k):
        return heapq.nsmallest(k, nums)

    def viaSort(self, nums, k):
        return sorted(nums)[:k]
