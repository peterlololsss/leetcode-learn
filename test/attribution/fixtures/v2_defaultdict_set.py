from collections import defaultdict


class Solution:
    def findDuplicate(self, paths):
        by_content = defaultdict(set)
        for p in paths:
            head, *files = p.split()
            for f in files:
                name, body = f.split("(")
                by_content[body].add(head + "/" + name)
        return [list(v) for v in by_content.values() if len(v) > 1]
