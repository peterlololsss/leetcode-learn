import heapq


class Solution:
    def kSmallest(self, nums, k):
        return sorted(nums)[:k]

    def scratch(self, nums, k):
        return heapq.nsmallest(k, nums)


if __name__ == "__main__":
    print(Solution().scratch([3, 1, 2], 2))
