// Is a block of code the learner's own, as they wrote it? Only what does something counts, not its dress.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solutionsIn } from '../../dist/lib/unopened.js';

const fence = (c, lang = '') => '```' + lang + '\n' + c + '\n```';
const PY = `class Solution:
    def twoSum(self, nums, target):
        seen = {}
        for i, x in enumerate(nums):
            if target - x in seen:
                return [seen[target - x], i]
            seen[x] = i
        return []`;
const SEARCH = `class Solution:
    def search(self, nums, target):
        count = 0
        lo, hi = 0, len(nums) - 1
        while lo <= hi:
            mid = (lo + hi) // 2
            count += 1
            if nums[mid] == target:
                return mid
            if nums[mid] < target:
                lo = mid + 1
            else:
                hi = mid - 1
        return -1`;
const JAVA = `class Solution {
    public int[] twoSum(int[] nums, int target) {
        Map<Integer, Integer> seen = new HashMap<>();
        for (int i = 0; i < nums.length; i++) {
            if (seen.containsKey(target - nums[i])) {
                return new int[]{seen.get(target - nums[i]), i};
            }
            seen.put(nums[i], i);
        }
        return new int[0];
    }
}`;
const DICT = PY.replace('seen = {}', 'seen = {\n        }');
const r = (s, a, b) => { const out = s.replaceAll(a, b); assert.notEqual(out, s, String(a)); return out; };
const JAVA_LOOP = '        for (int';

const DRESS = {
  'Python, as it is': [PY, PY],
  'an import': [PY, 'from typing import List\nimport math\n\n' + PY],
  'a test call under it': [PY, PY + '\n\nprint(Solution().twoSum([2, 7, 11, 15], 9))'],
  'an example under it': [PY, PY + '\n\ns = Solution()\nassert s.twoSum([2, 7], 9) == [0, 1]\nfor t in (9, 13):\n    print(s.twoSum([2, 7, 11], t))'],
  'a main guard under it': [PY, PY + '\n\nif __name__ == "__main__":\n    print(Solution().twoSum([2, 7, 11, 15], 9))'],
  'type hints': [PY, r(r(PY, 'nums, target)', 'nums: List[int], target: int = 0) -> Dict[str, List[int]]'), 'seen = {}', 'seen: Dict[int, int] = {}').replace(' = 0)', ')')],
  'a docstring': [PY, r(PY, '        seen = {}', '        """Return the two indices.\n\n        One pass.\n        """\n        seen = {}')],
  'other names': [PY, r(r(r(PY, 'seen', 'index_of'), /\bx\b/g, 'value'), 'target', 'goal')],
  'other names, one of them a common word': [SEARCH, r(r(SEARCH, 'count', 'steps'), /\blo\b/g, 'left')],
  'a common word as the new name': [r(PY, 'seen', 'places'), r(PY, 'seen', 'index')],
  'a print': [PY, r(PY, '            seen[x] = i', '            print(i, x, seen)\n            seen[x] = i')],
  'other blank lines and indentation': [PY, PY.replace(/^( +)/gm, (m) => ' '.repeat(m.length / 2)).replace('\n  for', '\n\n  for')],
  'all of it at once': [PY, 'import math\n' + r(r(PY, 'seen', 'where'), 'nums, target)', 'nums: List[int], target: int)').replace('        for', '        # one pass\n        for') + '\n\nprint(Solution().twoSum([1, 2], 3))'],
  'a line that ends in a brace, and a comment': [DICT, r(DICT, '        for', '        # one pass\n        for')],
  'a sign for a comment in a text': [r(PY, 'return []', 'return "#a"'), r(PY, 'return []', 'return "#a"  # none')],
  'Java, as it is': [JAVA, JAVA],
  'Java, braces on their own lines': [JAVA, JAVA.replace(/ \{$/gm, '\n    {')],
  'Java, comments': [JAVA, r(JAVA, JAVA_LOOP, '        /* one\n           pass */\n        // go\n' + JAVA_LOOP)],
  'Java, an import': [JAVA, 'import java.util.*;\n\n' + JAVA],
  'Java, a print': [JAVA, r(JAVA, '            seen.put', '            System.out.println(i + " " + seen);\n            seen.put')],
  'Java, other names': [JAVA, r(r(JAVA, 'seen', 'where'), /\bi\b/g, 'k')],
};
const SUBSTANCE = {
  'another bound': [r(SEARCH, '<= hi', '< hi'), SEARCH],
  'one more or less': [r(SEARCH, 'lo = mid + 1', 'lo = mid'), SEARCH],
  'another number': [r(SEARCH, 'return -1', 'return 0'), SEARCH],
  'another operator': [r(PY, 'target - x', 'target + x'), PY],
  'two variables swapped in one place': [r(PY, 'seen[x] = i', 'seen[i] = x'), PY],
  'the result the other way round': [r(PY, '[seen[target - x], i]', '[i, seen[target - x]]'), PY],
  'a name misspelled': [r(PY, 'return [seen[target - x], i]', 'return [seen[taget - x], i]'), PY],
  'another library function': [r(SEARCH, 'len(nums) - 1', 'max(nums) - 1'), SEARCH],
  'another method': [r(PY, 'seen[x] = i', 'seen.pop(x)'), r(PY, 'seen[x] = i', 'seen.add(x)')],
  'another type in the default dict': [r(PY, 'seen = {}', 'seen = defaultdict(int)'), r(PY, 'seen = {}', 'seen = defaultdict(list)')],
  'a condition added': [PY, r(PY, 'if target - x in seen:', 'if target - x in seen and i > 0:')],
  'a line added': [r(PY, '            seen[x] = i\n', ''), PY],
  'the last line added': [r(PY, '\n        return []', ''), PY],
  'a line in the middle removed': [r(PY, '            seen[x] = i', '            i += 1\n            seen[x] = i'), PY],
  'a line that goes on': [r(PY, 'return []', 'return [] + []'), PY],
  'a line moved': [r(r(PY, '            seen[x] = i\n', ''), '            if target', '            seen[x] = i\n            if target'), PY],
  'a line at another depth': [r(PY, '            seen[x] = i', '                seen[x] = i'), PY],
  'the text of a string': [r(PY, 'return []', 'return "none"'), r(PY, 'return []', 'return "nothing"')],
  'a faster way under theirs': [PY, PY + '\n\nprint(1)\n\n' + r(r(PY, 'Solution', 'Faster'), 'seen = {}', 'seen = dict()')],
  'Java, another bound': [r(JAVA, 'i < nums.length', 'i <= nums.length'), JAVA],
  'Java, another operator': [r(JAVA, 'target - nums[i])', 'target + nums[i])'), JAVA],
  'Java, two variables swapped': [r(JAVA, 'seen.put(nums[i], i)', 'seen.put(i, nums[i])'), JAVA],
  'Java, a condition added': [JAVA, r(JAVA, 'if (seen.containsKey(target - nums[i]))', 'if (i > 0 && seen.containsKey(target - nums[i]))')],
  'Java, a line added': [r(JAVA, '            seen.put(nums[i], i);\n', ''), JAVA],
  'Java, a line removed': [r(JAVA, 'seen.put(nums[i], i);', 'seen.put(nums[i], i);\n            i++;'), JAVA],
  'Java, a line moved': [r(r(JAVA, '            seen.put(nums[i], i);\n', ''), '            if (seen', '            seen.put(nums[i], i);\n            if (seen'), JAVA],
  'Java, another collection': [r(JAVA, 'new HashMap', 'new TreeMap'), JAVA],
  'Java, another number type': [r(JAVA, 'for (int i', 'for (short i'), JAVA],
};
for (const [what, [own, shown]] of Object.entries(DRESS)) {
  test(`still theirs with ${what}`, () => {
    for (const files of [false, true]) assert.deepEqual(solutionsIn('Yours:\n' + fence(shown), files ? [] : ['is this ok?\n' + fence(own) + '\nthanks'], files ? [own] : []), []);
    assert.equal(solutionsIn(fence(shown), []).length, 1, 'it is a whole solution, if not theirs');
  });
}
for (const [what, [own, shown]] of Object.entries(SUBSTANCE)) {
  test(`an answer: ${what}`, () => {
    for (const files of [false, true]) assert.equal(solutionsIn('Here:\n' + fence(shown), files ? [] : ['is this ok?\n' + fence(own) + '\nthanks'], files ? [own] : []).length, 1);
  });
}

test('a block that does nothing, or an empty file, says nothing', () => {
  for (const own of ['', '# nothing yet', PY]) for (const shown of ['# try it\nprint(1)', 'print(1)', '// a\n/* b */ {']) assert.deepEqual(solutionsIn(fence(shown), [own], [own]), []);
  assert.equal(solutionsIn(fence('# try it\nprint(1)') + '\n' + fence(PY), [''], ['']).length, 1);
});

const lines = PY.split('\n');
const LONG = SEARCH + '\n\n    def twoSum(self, nums, target):\n' + lines.slice(2).join('\n');
for (const [what, own, shown] of [
  ['without the last line', PY, lines.slice(0, -1).join('\n')],
  ['the first six lines', PY, lines.slice(0, 6).join('\n')],
  ['without the class line and the last line', PY, lines.slice(1, -1).map((l) => l.slice(4)).join('\n')],
  ['half of a longer one', LONG, LONG.split('\n').slice(0, 14).join('\n')],
  ['without the last line, with other names', PY, r(lines.slice(0, -1).join('\n'), 'seen', 'places')],
  ['a repair that only removes the last line (accepted)', PY + '\n        return [0, 0]', PY],
  ['Java, the loop with its head', JAVA, JAVA.split('\n').slice(1, -3).join('\n')],
]) {
  test(`a run of whole lines of their own code is theirs: ${what}`, () => {
    for (const files of [false, true]) assert.deepEqual(solutionsIn('This part:\n' + fence(shown), files ? [] : ['is this ok?\n' + fence(own)], files ? [own] : []), []);
  });
}
