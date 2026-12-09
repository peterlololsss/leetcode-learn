class Solution:
    def longestCommonPrefix(self, strs):
        root = {}
        for w in strs:
            node = root
            for ch in w:
                node = node.setdefault(ch, {})
            node["$"] = True
        out = []
        node = root
        while len(node) == 1 and "$" not in node:
            ch = next(iter(node))
            out.append(ch)
            node = node[ch]
        return "".join(out)
