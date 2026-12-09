class Solution:
    def joinWords(self, words):
        line = ""
        for w in words:
            line += w + ","
        line = line[:-1]
        return line
