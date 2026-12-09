class Solution:
    def evalRPN(self, tokens):
        vals = []
        for tok in tokens:
            if tok in ("+", "-", "*", "/"):
                a, b = vals[-2], vals[-1]
                if tok == "+":
                    r = a + b
                elif tok == "-":
                    r = a - b
                elif tok == "*":
                    r = a * b
                else:
                    r = int(a / b)
                vals[-2:] = [r]
            else:
                vals += [int(tok)]
        return vals[0]
