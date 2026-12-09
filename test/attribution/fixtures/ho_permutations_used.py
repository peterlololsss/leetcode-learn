class Solution:
    def permute(self, nums):
        out, cur = [], []
        used = [False] * len(nums)

        def bt():
            if len(cur) == len(nums):
                out.append(cur.copy())
                return
            for i, x in enumerate(nums):
                if used[i]:
                    continue
                used[i] = True
                cur.append(x)
                bt()
                cur.pop()
                used[i] = False

        bt()
        return out
