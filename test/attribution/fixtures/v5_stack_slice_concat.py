class Solution:
    def simplifyPath(self, path):
        parts = []
        for name in path.split("/"):
            if name == "..":
                parts = parts[:-1]
            elif name and name != ".":
                parts = parts + [name]
        return "/" + "/".join(parts)
