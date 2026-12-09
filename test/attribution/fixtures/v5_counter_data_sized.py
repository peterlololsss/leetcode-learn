class Solution:
    def totalFruit(self, fruits):
        have = [0] * (max(fruits) + 1)
        kinds = 0
        left = 0
        best = 0
        for right, f in enumerate(fruits):
            have[f] += 1
            if have[f] == 1:
                kinds += 1
            while kinds > 2:
                have[fruits[left]] -= 1
                if have[fruits[left]] == 0:
                    kinds -= 1
                left += 1
            best = max(best, right - left + 1)
        return best
