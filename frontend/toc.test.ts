import { expect, test } from "bun:test";
import { extractHeadings, plainText } from "./toc.ts";

test("extracts ATX and setext headings with their lines", () => {
  const source = `# One

Text

## Two

More

Three
====

### Three point one

End
`;
  const headings = extractHeadings(source);
  expect(headings.map((heading) => [heading.level, heading.text, heading.line])).toEqual([
    [1, "One", 1],
    [2, "Two", 5],
    [1, "Three", 9],
    [3, "Three point one", 12],
  ]);
});

test("ignores headings inside code blocks", () => {
  const source = `# Real

\`\`\`md
# False
\`\`\`

## Other
`;
  const headings = extractHeadings(source);
  expect(headings.map((heading) => heading.text)).toEqual(["Real", "Other"]);
});

test("computes the end of each section by level", () => {
  const source = `# A

## B

### C

## D

# E
`;
  const headings = extractHeadings(source);
  expect(headings.map((heading) => [heading.text, heading.sectionEnd])).toEqual([
    ["A", 9],
    ["B", 7],
    ["C", 7],
    ["D", 9],
    ["E", 11],
  ]);
});

test("cleans the inline markup from the title", () => {
  expect(plainText("**Hello** and [world](https://x) `code`")).toBe("Hello and world code");
  expect(plainText("![alt](img.png) title")).toBe("alt title");
});

test("works with CRLF line endings", () => {
  const source = "# One\r\n\r\n## Two\r\n";
  const headings = extractHeadings(source);
  expect(headings.map((heading) => [heading.text, heading.line])).toEqual([
    ["One", 1],
    ["Two", 3],
  ]);
});
