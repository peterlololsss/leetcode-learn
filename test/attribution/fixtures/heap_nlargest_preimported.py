class Solution:
    def topKFrequent(self, nums, k):
        freq = Counter(nums)
        return nlargest(k, freq.keys(), key=freq.get)
