class Solution:
    def describe(self, x):
        match x:
            case 0:
                return "zero"
            case _:
                return "other"
