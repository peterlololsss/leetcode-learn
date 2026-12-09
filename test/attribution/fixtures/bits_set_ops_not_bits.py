class Solution:
    def intersection(self, a, b):
        sa, sb = set(a), set(b)
        both = sa & sb
        either = sa | sb
        flag = (len(a) > 3) | (len(b) > 3)
        return list(both) if flag or either else []
