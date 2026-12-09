class MinStack:
    def __init__(self):
        self.s = []
        self.mins = []

    def push(self, val):
        self.s.append(val)
        if not self.mins or val <= self.mins[-1]:
            self.mins.append(val)

    def pop(self):
        if self.s.pop() == self.mins[-1]:
            self.mins.pop()

    def top(self):
        return self.s[-1]

    def getMin(self):
        return self.mins[-1]
